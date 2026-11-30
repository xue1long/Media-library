#!/usr/bin/env node
// 从「视频转录」里补缺失的小红书发布时间。
// 手机 UA 打开笔记页（带 CSV 里存下的 xsec_token），发布时间就在页面的
// __INITIAL_STATE__.noteData.data.noteData.time（毫秒）。
//
//   node tools/fetch-xhs-dates.mjs --limit 5        # 冒烟
//   node tools/fetch-xhs-dates.mjs                  # 全量，写 reports/xhs-dates-<日期>.jsonl
//   node tools/fill-published.mjs --from-jsonl reports/xhs-dates-<日期>.jsonl --write
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDb, localIso } from '../server/db.mjs';
import { loadCookieHeader, fetchNotePage, normalizeNoteUrl, sleep } from './favorites/lib.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const LIB = process.env.LIB_DIR || path.join(ROOT, 'library');

const argv = process.argv.slice(2);
const flag = (n) => argv.includes('--' + n);
const opt = (n, d) => {
  const i = argv.indexOf('--' + n);
  return i >= 0 ? argv[i + 1] : d;
};
const cfg = {
  limit: Number(opt('limit', '0')) || 0,
  gap: Number(opt('gap', '300')) || 0,
  concurrency: Math.max(1, Number(opt('concurrency', '3')) || 3),
  resume: opt('resume', ''),
  // 登录一次后把 cookies 存这里（library/ 不入库）；存在就自动带上。
  cookies: opt('cookies', path.join(ROOT, 'library', 'xhs-cookies.txt')),
  out: opt('out', path.join(ROOT, 'reports', 'xhs-dates-' + new Date().toISOString().slice(0, 10) + '.jsonl'))
};

const cookieHeader = loadCookieHeader(cfg.cookies);

/** 详情页拿到发布时间就够；其余字段见 xhs-lib.parseNotePage。 */
async function fetchNote(url, id) {
  const note = await fetchNotePage(url, id, cookieHeader);
  return { time: note.time, title: note.title, type: note.type };
}

const db = openDb(LIB);
const rows = db.prepare(
  "SELECT id, title, source, origin FROM assets WHERE deletedAt IS NULL AND collection = '视频转录' AND (publishedAt IS NULL OR publishedAt = '')"
).all();

const targets = [];
let skippedNoToken = 0;
for (const r of rows) {
  let key = '';
  try { key = JSON.parse(r.origin || '{}').id || ''; } catch {}
  if (!key.startsWith('xiaohongshu:')) continue;
  if (!r.source || !r.source.includes('xsec_token')) { skippedNoToken += 1; continue; }
  targets.push({ assetId: r.id, originId: key, noteId: key.slice('xiaohongshu:'.length), title: r.title, url: normalizeNoteUrl(r.source) });
}
const list = cfg.limit ? targets.slice(0, cfg.limit) : targets;
db.close();

// --resume：沿用一个已有的 jsonl，跳过里面已经成功的，把新结果继续追加进去。
let doneIds = new Set();
if (cfg.resume) {
  cfg.out = cfg.resume;
  if (fs.existsSync(cfg.out)) {
    for (const line of fs.readFileSync(cfg.out, 'utf8').split(/\r?\n/)) {
      try { const rec = JSON.parse(line); if (rec.ok) doneIds.add(rec.origin_id); } catch {}
    }
  }
}
const todo = list.filter((t) => !doneIds.has(t.originId));
if (doneIds.size) console.log('续跑：跳过已完成 ' + doneIds.size + ' 条，剩余 ' + todo.length + ' 条');
fs.mkdirSync(path.dirname(cfg.out), { recursive: true });
if (!doneIds.size) fs.writeFileSync(cfg.out, '', 'utf8');

const records = [];
let done = 0;
let blockedStreak = 0;
let stopping = false;
async function worker() {
  while (!stopping) {
    const t = todo[done];
    if (!t) return;
    done += 1;
    const seq = done;
    let rec = { ok: false, platform: 'xiaohongshu', asset_id: t.assetId, origin_id: t.originId, url: t.url, title: t.title };
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const note = await fetchNote(t.url, t.noteId);
        rec = Object.assign(rec, { ok: true, published_at: localIso(new Date(note.time)), note_type: note.type, page_title: note.title });
        blockedStreak = 0;
        break;
      } catch (err) {
        rec.error = String((err && err.message) || err);
        // 被风控就别重试同一页——重试只会把惩罚窗口续长。
        if (/^blocked/.test(rec.error)) break;
        if (attempt === 0) await sleep(1500);
      }
    }
    if (/^blocked/.test(rec.error || '')) {
      blockedStreak += 1;
      if (blockedStreak >= 4) stopping = true;
    }
    records.push(rec);
    fs.appendFileSync(cfg.out, JSON.stringify(rec) + '\n');
    if (cfg.limit) console.log(JSON.stringify(rec));
    if (seq % 25 === 0 || seq === todo.length) {
      console.log('进度 ' + seq + '/' + todo.length + '（成功 ' + records.filter((r) => r.ok).length + '，失败 ' + records.filter((r) => !r.ok).length + '）');
    }
    await sleep(cfg.gap + Math.floor(Math.random() * 700));
  }
}

await Promise.all(Array.from({ length: Math.min(cfg.concurrency, todo.length) }, worker));

const ok = records.filter((r) => r.ok).length;
console.log(JSON.stringify({
  targets: targets.length, skippedDone: doneIds.size, processed: records.length,
  filled: ok, failed: records.length - ok, stoppedByRateLimit: stopping,
  skippedNoToken, reportFile: cfg.out,
  samples: records.filter((r) => r.ok).slice(0, 3).map((r) => ({ id: r.origin_id, at: r.published_at, title: r.page_title }))
}, null, 2));
