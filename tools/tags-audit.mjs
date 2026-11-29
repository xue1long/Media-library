#!/usr/bin/env node
// 打标池体检（只读）：每个集合的池覆盖率、池外标签、正则生成标签。
// 用法：npm run tags:audit [-- --collection "AI 生图参考"] [--json]
// 口径见 docs/tagging-pools.md：覆盖率 = 至少带一个池内标签的素材占比；
// 池外标签 = 不在池里、也没命中池正则的标签（导入来源与历史遗留）。
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { createPools } from '../server/pools.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const LIB = process.env.LIB_DIR || path.join(ROOT, 'library');
const POOLS = process.env.POOLS_DIR || path.join(ROOT, 'pools');

const argv = process.argv.slice(2);
const opt = (name) => {
  const i = argv.indexOf('--' + name);
  return i >= 0 ? argv[i + 1] : null;
};
const flag = (name) => argv.includes('--' + name);

const dbFile = opt('db') || path.join(LIB, 'atlas.sqlite');
if (!fs.existsSync(dbFile)) {
  console.error('找不到数据库：' + dbFile + '（先 npm start 或 npm run scan）');
  process.exit(1);
}

const db = new DatabaseSync(dbFile, { readOnly: true });
const rows = db.prepare('SELECT collection, tags FROM assets WHERE deletedAt IS NULL').all();
db.close();

const pools = createPools({ dir: POOLS });
const only = opt('collection');

const groups = new Map();
for (const row of rows) {
  const collection = row.collection || '(未分类)';
  if (only && collection !== only) continue;
  const g = groups.get(collection) || { assets: 0, tagCounts: new Map(), tagLists: [], totalTags: 0, covered: 0 };
  const tags = JSON.parse(row.tags || '[]');
  g.assets += 1;
  g.totalTags += tags.length;
  g.tagLists.push(tags);
  for (const t of tags) g.tagCounts.set(t, (g.tagCounts.get(t) || 0) + 1);
  groups.set(collection, g);
}

// 每个集合的池只解析一次；池判定复用它算覆盖率。
const inPoolOf = new Map();
for (const collection of groups.keys()) {
  const pool = pools.poolFor(collection);
  inPoolOf.set(collection, (tag) => !!pool && (pool.byName.has(tag) || (pool.aliases && pool.aliases[tag]) || pool.patterns.some((re) => re.test(tag))));
}

function width(s) {
  let w = 0;
  for (const ch of String(s)) w += ch.codePointAt(0) > 0x2e7f ? 2 : 1;
  return w;
}
const pad = (s, n) => String(s) + ' '.repeat(Math.max(0, n - width(s)));

const out = [];
const names = [...groups.keys()].sort((a, b) => groups.get(b).assets - groups.get(a).assets);
for (const collection of names) {
  const g = groups.get(collection);
  const inPool = inPoolOf.get(collection);
  const outOfPool = new Map();
  for (const [tag, n] of g.tagCounts) if (!inPool(tag)) outOfPool.set(tag, n);
  let outOfPoolMounts = 0;
  for (const n of outOfPool.values()) outOfPoolMounts += n;
  for (const tags of g.tagLists) if (tags.some(inPool)) g.covered += 1;
  const pool = pools.poolFor(collection);
  out.push({
    collection,
    file: pools.fileFor(collection) || '(无池)',
    poolTags: pool ? pool.entries.length : 0,
    assets: g.assets,
    distinctTags: g.tagCounts.size,
    coverage: g.assets ? g.covered / g.assets : 0,
    avgTags: g.assets ? g.totalTags / g.assets : 0,
    outOfPool: outOfPool.size,
    outOfPoolMounts,
    outOfPoolTags: [...outOfPool.entries()].sort((a, b) => b[1] - a[1]).slice(0, 15).map(([t, n]) => ({ tag: t, mounts: n }))
  });
}

if (flag('json')) {
  console.log(JSON.stringify(out, null, 2));
  process.exit(0);
}

console.log('打标池体检  ' + dbFile);
console.log('池目录      ' + POOLS);
console.log('');
console.log(pad('集合', 18) + pad('池文件', 18) + pad('池标签', 7) + pad('素材', 8) + pad('在用标签', 9) +
  pad('池覆盖', 8) + pad('均标签', 7) + '池外(种/挂载)');
console.log('-'.repeat(96));
for (const r of out) {
  console.log(
    pad(r.collection, 18) + pad(r.file, 18) + pad(r.poolTags, 7) + pad(r.assets, 8) +
    pad(r.distinctTags, 9) + pad((r.coverage * 100).toFixed(1) + '%', 8) +
    pad(r.avgTags.toFixed(2), 7) + r.outOfPool + ' / ' + r.outOfPoolMounts
  );
}
const flagged = out.filter((r) => r.outOfPool > 0);
if (flagged.length) {
  console.log('');
  console.log('池外标签（迁移进池，或确认是导入来源）：');
  for (const r of flagged) {
    console.log('  ' + r.collection + '：' + r.outOfPoolTags.map((t) => t.tag + '×' + t.mounts).join('、'));
  }
}
