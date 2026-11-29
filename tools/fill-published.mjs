#!/usr/bin/env node
// 给缺发布时间的素材从平台接口补 publishedAt（只补空，不覆盖，不动其它字段）。
// 目前只做 B站：/x/web-interface/view?bvid=… → data.pubdate（unix 秒）。
//
//   node tools/fill-published.mjs --dry-run          # 只查不写，出报告
//   node tools/fill-published.mjs --write            # 实写库
//   node tools/fill-published.mjs --limit 5 --dry-run # 冒烟
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDb, writeAsset, localIso } from '../server/db.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const LIB = process.env.LIB_DIR || path.join(ROOT, 'library');
const BASE = process.env.ATLAS_API || 'http://127.0.0.1:7788';

const argv = process.argv.slice(2);
const flag = (n) => argv.includes('--' + n);
const opt = (n, d) => {
  const i = argv.indexOf('--' + n);
  return i >= 0 ? argv[i + 1] : d;
};
const cfg = {
  write: flag('write'),
  gap: Number(opt('gap', '350')) || 0,
  limit: Number(opt('limit', '0')) || 0,
  out: opt('out', path.join(ROOT, 'reports', 'fill-published-' + new Date().toISOString().slice(0, 10) + '.json'))
};

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

async function biliPubdate(bvid) {
  const url = 'https://api.bilibili.com/x/web-interface/view?bvid=' + encodeURIComponent(bvid);
  const res = await fetch(url, {
    headers: { 'User-Agent': UA, Referer: 'https://www.bilibili.com/', Accept: 'application/json' },
    signal: AbortSignal.timeout(15000)
  });
  if (!res.ok) throw new Error('HTTP ' + res.status);
  const data = await res.json();
  if (data.code !== 0 || !data.data) throw new Error('code ' + data.code + '：' + (data.message || ''));
  const pub = Number(data.data.pubdate) || 0;
  if (!pub) throw new Error('没有 pubdate');
  return pub;
}

/** unix 秒 → 本地 ISO（与库里的 createdAt 同格式：YYYY-MM-DDTHH:mm:ss） */
function isoOf(unix) {
  return localIso(new Date(unix * 1000));
}

const db = openDb(LIB);
const rows = db.prepare(
  "SELECT id, origin FROM assets WHERE deletedAt IS NULL AND collection = '视频转录' AND (publishedAt IS NULL OR publishedAt = '')"
).all();

const targets = [];
for (const r of rows) {
  let key = '';
  try { key = JSON.parse(r.origin || '{}').id || ''; } catch {}
  if (!key.startsWith('bilibili:')) continue;
  targets.push({ id: r.id, bvid: key.slice('bilibili:'.length) });
}
const list = cfg.limit ? targets.slice(0, cfg.limit) : targets;

const report = { generatedAt: new Date().toISOString(), dryRun: !cfg.write, scanned: rows.length, targets: targets.length, processed: list.length, filled: 0, failed: [], samples: [] };

for (let i = 0; i < list.length; i++) {
  const t = list[i];
  let unix;
  try {
    unix = await biliPubdate(t.bvid);
  } catch (err) {
    report.failed.push({ id: t.id, bvid: t.bvid, error: String((err && err.message) || err) });
    await new Promise((r) => setTimeout(r, cfg.gap));
    continue;
  }
  const publishedAt = isoOf(unix);
  if (report.samples.length < 5) report.samples.push({ id: t.id, bvid: t.bvid, publishedAt });
  if (cfg.write) writeAsset(db, t.id, { publishedAt });
  report.filled += 1;
  if ((i + 1) % 25 === 0) console.log('进度 ' + (i + 1) + '/' + list.length + '（已补 ' + report.filled + '，失败 ' + report.failed.length + '）');
  await new Promise((r) => setTimeout(r, cfg.gap));
}

db.close();
fs.mkdirSync(path.dirname(cfg.out), { recursive: true });
fs.writeFileSync(cfg.out, JSON.stringify(report, null, 2), 'utf8');
console.log(JSON.stringify({
  dryRun: report.dryRun, targets: report.targets, processed: report.processed,
  filled: report.filled, failed: report.failed.length, reportFile: cfg.out
}, null, 2));
if (report.failed.length) console.log('失败示例：' + JSON.stringify(report.failed.slice(0, 3)));
