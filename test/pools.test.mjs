// 打标池：集合 → 池文件 → 候选；写入时池内放行、既有池外标签保留、新池外标签自动入池。
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startServer } from '../server/index.mjs';
import { mergeAxisTag } from '../server/pools.mjs';

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64'
);

let tmp;
let app;
let poolsDir;
let eagle;
let library;
let assetId;

const api = (p, init) => fetch('http://127.0.0.1:' + app.port + p, init);
const json = async (p, init) => {
  const r = await api(p, init);
  return { status: r.status, body: await r.json() };
};
const patchTags = (id, tags) => json('/api/assets/' + id, {
  method: 'PATCH',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ tags })
});
const readPool = () => JSON.parse(fs.readFileSync(path.join(poolsDir, 'main.json'), 'utf8'));

before(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-pools-'));
  eagle = path.join(tmp, 'eagle');
  library = path.join(tmp, 'library');
  poolsDir = path.join(tmp, 'pools');
  fs.mkdirSync(path.join(eagle, 'images'), { recursive: true });
  fs.mkdirSync(poolsDir, { recursive: true });
  fs.writeFileSync(path.join(eagle, 'metadata.json'), JSON.stringify({
    folders: [{ id: 'F1', name: '主图', children: [] }]
  }));
  const dir = path.join(eagle, 'images', 'AAA.info');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'pic.png'), PNG);
  fs.writeFileSync(path.join(dir, 'metadata.json'), JSON.stringify({
    id: 'AAA', name: '样例甲', size: PNG.length, btime: Date.now(), mtime: 1700000000000,
    lastModified: 1700000000000, ext: 'png', tags: ['样例'], folders: ['F1'],
    isDeleted: false, url: '', annotation: '', width: 1, height: 1, noThumbnail: false,
    palettes: [{ color: [251, 140, 111], ratio: 25 }]
  }));
  fs.writeFileSync(path.join(poolsDir, 'pools.json'), JSON.stringify({
    default: 'generic.json',
    collections: { '主图': 'main.json' }
  }));
  fs.writeFileSync(path.join(poolsDir, 'main.json'), JSON.stringify({
    name: '主图池',
    patterns: ['^MJ v[0-9.]+$'],
    aliases: { '旧标签': '摄影' },
    tags: [{ name: '摄影', sort_order: 10 }]
  }));
  fs.writeFileSync(path.join(poolsDir, 'generic.json'), JSON.stringify({
    name: '通用池', tags: [{ name: '其他', sort_order: 10 }]
  }));

  app = await startServer({ port: 0, libraryDir: library, eagleDir: eagle, poolsDir, seed: false, root: process.cwd() });
  const scan = await json('/api/scan', { method: 'POST' });
  assert.equal(scan.status, 200);
  const boot = await json('/api/bootstrap');
  assetId = boot.body.assets[0].id;
});

after(async () => {
  if (app) await app.close();
  if (tmp) fs.rmSync(tmp, { recursive: true, force: true });
});

test('GET /api/pools：集合绑定与有序候选', async () => {
  const { status, body } = await json('/api/pools');
  assert.equal(status, 200);
  assert.equal(body.collections['主图'], 'main.json');
  assert.deepEqual(body.pools['main.json'].tags, ['摄影']);
  assert.equal(body.pools['main.json'].name, '主图池');
  assert.deepEqual(body.pools['main.json'].patterns, ['^MJ v[0-9.]+$']);
  assert.deepEqual(body.pools['main.json'].aliases, { '旧标签': '摄影' });
});

test('池内标签放行；素材上已有的池外标签保留且不污染池', async () => {
  // 扫描带进来 ['样例']（池外），PATCH 加一个池内的「摄影」。
  const before = readPool();
  const { status, body } = await patchTags(assetId, ['样例', '摄影']);
  assert.equal(status, 200);
  assert.deepEqual(body.tags, ['样例', '摄影'], '导入来的池外标签不能被清掉');
  assert.deepEqual(readPool(), before, '池内标签与既有池外标签都不该写回池');
});

test('现场新建的标签自动入池（Q3：人工可新增）', async () => {
  const { status, body } = await patchTags(assetId, ['摄影', '新标签']);
  assert.equal(status, 200);
  assert.deepEqual(body.tags, ['摄影', '新标签']);
  assert.ok(readPool().tags.some((t) => t.name === '新标签'), '新标签应写回池文件');
  const pools = await json('/api/pools');
  assert.ok(pools.body.pools['main.json'].tags.includes('新标签'));
});

test('正则生成的标签（MJ v8.2）视为池内', async () => {
  const before = readPool();
  const { status, body } = await patchTags(assetId, ['摄影', 'MJ v8.2']);
  assert.equal(status, 200);
  assert.deepEqual(body.tags, ['摄影', 'MJ v8.2']);
  assert.deepEqual(readPool(), before, '命中正则的标签不该进池');
});

test('重复标签去重，超过 40 个按上限截断', async () => {
  const dup = await patchTags(assetId, ['摄影', '摄影']);
  assert.deepEqual(dup.body.tags, ['摄影']);

  const many = Array.from({ length: 45 }, (_, i) => '标签' + i);
  const { body } = await patchTags(assetId, many);
  assert.equal(body.tags.length, 40);
});

test('别名归一：写入旧名得到新名，且不污染池', async () => {
  const before = readPool();
  const { status, body } = await patchTags(assetId, ['旧标签']);
  assert.equal(status, 200);
  assert.deepEqual(body.tags, ['摄影'], '旧名应被归一为新名');
  assert.deepEqual(readPool(), before, '旧名不该被当作新标签写回池');
});

test('只并一个轴：替换该轴旧值、其它轴原样、判不出时不动', () => {
  const pool = {
    byName: new Map([
      ['B站', { axis: 'P' }],
      ['网文写作', { axis: 'A' }],
      ['实操教程', { axis: 'D' }],
      ['观点经验', { axis: 'D' }]
    ])
  };
  const old = ['B站', '网文写作'];
  assert.deepEqual(mergeAxisTag(pool, old, 'D', '观点经验'), ['B站', '网文写作', '观点经验']);
  assert.deepEqual(mergeAxisTag(pool, ['B站', '实操教程'], 'D', '观点经验'), ['B站', '观点经验'], '旧 D 应被替换而不是叠加');
  assert.deepEqual(mergeAxisTag(pool, ['B站', '实操教程'], 'D', ''), ['B站', '实操教程'], '判不出时整组不动');
  assert.deepEqual(old, ['B站', '网文写作'], '不应改动传入数组');
});

// 真池文件的契约：加轴不改词、不造层级（ADR 0020）。这里直接读仓库里的 pools/ai-image.json。
// 注意池文件是可写数据（现场新建标签会追加到末尾且不带 axis），所以只钉「有轴的那一批」。
test('AI 生图参考池：48 个已归轴的标签全在，五轴计数固定，且不是三层（没有 parent）', () => {
  const pool = JSON.parse(fs.readFileSync(new URL('../pools/ai-image.json', import.meta.url), 'utf8'));
  assert.equal(pool.name, 'AI 生图参考');
  assert.ok(pool.tags.length >= 48, '这轮治理一个标签都不该删');

  const withAxis = pool.tags.filter((t) => t.axis);
  const byAxis = {};
  for (const tag of withAxis) {
    assert.ok(['S', 'B', 'U', 'M', 'J'].includes(tag.axis), '轴只能是 S/B/U/M/J：' + tag.name);
    byAxis[tag.axis] = (byAxis[tag.axis] || 0) + 1;
  }
  // 数字写死：轴归属变了说明词表被改过，应该有人明确改这个断言。
  assert.deepEqual(byAxis, { S: 16, B: 12, U: 15, M: 2, J: 3 });
  assert.ok(pool.tags.every((t) => t.parent === undefined), '平铺分组不是三层，不该有 parent');
  assert.equal(new Set(pool.tags.map((t) => t.name)).size, pool.tags.length, '标签名不重复');
  assert.ok(pool.tags.every((t) => Number.isFinite(t.sort_order)), '每个标签要有 sort_order（候选顺序）');
});

// 视频转录池的升域契约（ADR 0030）：图像生成 / 视频生成 是内容域，各自带 4 个题材。
// 池按标签名去重（normalizePool 对同名后者静默丢弃），所以「同名同时在 A 和 A2」是查不出来的坏数据。
test('视频转录池：图像生成 / 视频生成 是内容域且各带 4 个题材', () => {
  const pool = JSON.parse(fs.readFileSync(new URL('../pools/bili.json', import.meta.url), 'utf8'));
  assert.equal(pool.name, '视频转录');

  const byAxis = {};
  for (const tag of pool.tags) byAxis[tag.axis] = (byAxis[tag.axis] || 0) + 1;
  // 数字写死：轴归属变了说明词表被改过，应该有人明确改这个断言。
  assert.deepEqual(byAxis, { P: 3, A: 8, A2: 52, D: 8, J: 1 });

  const domains = pool.tags.filter((t) => t.axis === 'A').map((t) => t.name);
  for (const moved of ['图像生成', '视频生成']) {
    assert.ok(domains.includes(moved), moved + ' 应该是内容域');
  }
  assert.ok(!domains.some((d) => d.includes('·')), '域名不带 ·（否则和「域·题材」的命名撞车）');

  const subsOf = (d) => pool.tags.filter((t) => t.axis === 'A2' && t.parent === d);
  assert.equal(subsOf('图像生成').length, 4, '图像生成下 4 个题材');
  assert.equal(subsOf('视频生成').length, 4, '视频生成下 4 个题材');
  assert.equal(new Set(pool.tags.map((t) => t.name)).size, pool.tags.length, '标签名不重复');

  const names = pool.tags.map((t) => t.name);
  for (const tag of pool.tags.filter((t) => t.axis === 'A2')) {
    assert.ok(names.includes(tag.parent), '子主题的 parent 必须存在：' + tag.name);
  }
  for (const [from, to] of Object.entries(pool.aliases || {})) {
    assert.ok(names.includes(to), '别名目标必须存在：' + from + ' → ' + to);
  }
});
