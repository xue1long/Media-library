#!/usr/bin/env node
// 修存量 AI 字幕：早先的字幕抓取走了未签名的 /x/player/v2，会拿到别条视频的字幕。
// 这里按 origin.id 用签名接口重抓一遍，**正文不一致才覆盖**，不动人工字段、不碰整理版正文。
//
//   node tools/repair-bili-subtitles.mjs --dry-run          # 只比对，出报告
//   node tools/repair-bili-subtitles.mjs --write            # 实写库
//   node tools/repair-bili-subtitles.mjs --write --limit 20 # 冒烟
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDb, writeAsset, localIso } from '../server/db.mjs';
import { writeMeta, writeTexts } from '../server/assetdir.mjs';
import { loadCookieHeader } from './favorites/cookies.mjs';
import { fetchSubtitle } from './favorites/platforms/bilibili.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const LIB = process.env.LIB_DIR || path.join(ROOT, 'library');
const PRIVATE = process.env.PRIVATE_DIR || path.join(ROOT, '.local');
const DAY = localIso().slice(0, 10);

const argv = process.argv.slice(2);
const flag = (n) => argv.includes('--' + n);
const opt = (n, d) => {
  const i = argv.indexOf('--' + n);
  return i >= 0 ? argv[i + 1] : d;
};
const cfg = {
  write: flag('write'),
  gap: Number(opt('gap', '800')) || 0,
  limit: Number(opt('limit', '0')) || 0,
  cookie: opt('cookies', path.join(PRIVATE, 'bili-cookies.txt')),
  out: opt('out', path.join(ROOT, 'reports', 'repair-bili-subtitles-' + DAY + '.json'))
};

const cookieHeader = loadCookieHeader(cfg.cookie, 'bilibili.com');
if (!cookieHeader) {
  console.error('没有 B站 登录态：' + cfg.cookie + '（先跑 npm run sync:fav -- login --platform bilibili）');
  process.exit(1);
}

const db = openDb(LIB);
const rows = db.prepare(
  "SELECT id, title, source, body, dirty, origin FROM assets WHERE deletedAt IS NULL" +
  " AND origin LIKE '%\"platform\":\"bilibili\"%' AND origin LIKE '%\"subtitle\"%'"
).all();
const list = cfg.limit ? rows.slice(0, cfg.limit) : rows;

const report = {
  generatedAt: localIso(), dryRun: !cfg.write, scanned: rows.length, processed: 0,
  filled: 0, replaced: 0, same: 0, noneEmpty: 0,
  skippedFormatted: [], skippedHuman: [], keptNoSubtitle: [], failed: [],
  stoppedByRateLimit: false, changes: []
};

const bvidOf = (row, origin) => {
  const id = String(origin.id || '');
  if (id.startsWith('bilibili:')) return id.slice('bilibili:'.length);
  const m = /video\/(\w+)/.exec(String(row.source || ''));
  return m ? m[1] : '';
};

let blockedStreak = 0;
let stopping = false;
for (const row of list) {
  if (stopping) break;
  report.processed += 1;
  let origin = {};
  try { origin = JSON.parse(row.origin || '{}'); } catch {}
  const body = String(row.body || '');
  const bvid = bvidOf(row, origin);
  const item = { id: row.id, bvid, title: String(row.title || '').slice(0, 40) };

  // 人工改过的不动；整理/结构化过的正文（md 标题开头）也不动，留给人工决定要不要重跑整理。
  let dirty = [];
  try { dirty = JSON.parse(row.dirty || '[]'); } catch {}
  if (dirty.includes('body')) { report.skippedHuman.push(item); continue; }
  if (/^#/.test(body.trim())) { report.skippedFormatted.push(item); continue; }
  if (!bvid) { report.failed.push({ ...item, error: '没有 bvid' }); continue; }

  let subtitle;
  try {
    subtitle = await fetchSubtitle(bvid, { cookieHeader });
    blockedStreak = 0;
  } catch (err) {
    const message = String((err && err.message) || err);
    report.failed.push({ ...item, error: message });
    if (/^blocked/.test(message)) {
      blockedStreak += 1;
      if (blockedStreak >= 4) { stopping = true; report.stoppedByRateLimit = true; }
    }
    if (cfg.gap) await new Promise((r) => setTimeout(r, cfg.gap));
    continue;
  }

  const text = subtitle && subtitle.state === 'ok' ? String(subtitle.text || '') : '';
  if (!text) {
    if (body) report.keptNoSubtitle.push(item);
    else report.noneEmpty += 1;
  } else if (body === text) {
    report.same += 1;
  } else {
    const action = body ? 'replace' : 'fill';
    if (action === 'replace') report.replaced += 1; else report.filled += 1;
    if (report.changes.length < 400) {
      report.changes.push({ ...item, action, oldHead: body ? body.slice(0, 60) : '' });
    }
    if (cfg.write) {
      const patch = {
        body: text,
        bytes: Buffer.byteLength(text),
        status: 'ready',
        origin: { ...origin, subtitle: { state: 'ok', lan: subtitle.lan || '', at: localIso() } }
      };
      writeAsset(db, row.id, patch);
      // 文件才是权威：正文落 body.md，来源信息落 metadata.json
      try {
        writeTexts(LIB, row.id, { body: text });
        writeMeta(LIB, row.id, { status: patch.status, origin: patch.origin });
      } catch { /* 老布局素材没有素材目录，跳过 */ }
    }
  }

  if (report.processed % 25 === 0) {
    console.log('进度 ' + report.processed + '/' + list.length + '（补 ' + report.filled + '，换 ' + report.replaced + '，一致 ' + report.same + '，失败 ' + report.failed.length + '）');
  }
  if (cfg.gap) await new Promise((r) => setTimeout(r, cfg.gap + Math.floor(Math.random() * 300)));
}

db.close();
fs.mkdirSync(path.dirname(cfg.out), { recursive: true });
fs.writeFileSync(cfg.out, JSON.stringify(report, null, 2), 'utf8');

const summary = {
  dryRun: report.dryRun, scanned: report.scanned, processed: report.processed,
  filled: report.filled, replaced: report.replaced, same: report.same,
  skippedFormatted: report.skippedFormatted.length, skippedHuman: report.skippedHuman.length,
  keptNoSubtitle: report.keptNoSubtitle.length, noneEmpty: report.noneEmpty,
  failed: report.failed.length, stoppedByRateLimit: report.stoppedByRateLimit,
  reportFile: cfg.out
};
console.log(JSON.stringify(summary, null, 2));
if (report.keptNoSubtitle.length) console.log('签名接口也没字幕、但正文非空（可能是别人的字幕，需人工看）：' + JSON.stringify(report.keptNoSubtitle.slice(0, 3)));
if (report.failed.length) console.log('失败示例：' + JSON.stringify(report.failed.slice(0, 3)));
