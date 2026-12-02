#!/usr/bin/env node
// 来源监控的一次性入口：不开服务，直接跑一轮巡检（排查、补跑、给计划任务用）。
//
//   node tools/watch-once.mjs                # 跑所有到点的监控对象
//   node tools/watch-once.mjs --all          # 不管到没到点，全跑一遍
//   node tools/watch-once.mjs --id 3         # 只跑某一个
//   node tools/watch-once.mjs --add https://space.bilibili.com/30210365 [--interval 12] [--no-subtitles]
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  openDb, listWatchTargets, getWatchTarget, addWatchTarget, ensureCollection, localIso
} from '../server/db.mjs';
import { runWatchTarget, parseSpaceInput, spaceUrlOf } from '../server/watch.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const LIB = process.env.LIB_DIR || path.join(ROOT, 'library');
const COOKIES = path.join(LIB, 'bili-cookies.txt');
const XHS_COOKIES = path.join(LIB, 'xhs-cookies.txt');

const argv = process.argv.slice(2);
const flag = (n) => argv.includes('--' + n);
const opt = (n, d) => {
  const i = argv.indexOf('--' + n);
  return i >= 0 ? argv[i + 1] : d;
};

const db = openDb(LIB);

if (flag('add')) {
  const mid = parseSpaceInput(opt('add', ''));
  if (!mid) {
    console.error('认不出 UP 主：贴 https://space.bilibili.com/<mid> 这样的空间链接');
    process.exit(1);
  }
  const collection = opt('collection', '视频转录');
  ensureCollection(db, collection);
  const result = addWatchTarget(db, {
    sourceId: mid,
    name: opt('name', '') || mid,
    collection,
    tags: ['B站'],
    intervalHours: Number(opt('interval', '12')) || 12,
    subtitles: !flag('no-subtitles')
  });
  if (result.error) { console.error(result.error); process.exit(1); }
  console.log(JSON.stringify({ added: result.target, spaceUrl: spaceUrlOf(mid) }, null, 2));
  db.close();
  process.exit(0);
}

// 登录态不再在这里统一挡：不同平台各要各的（B站要 bili-cookies，小红书要 xhs-cookies，
// 抖音/收藏夹不要），缺什么由 runWatchTarget 写在这个对象的状态里。
const only = Number(opt('id', '0')) || 0;
const all = listWatchTargets(db);
const now = localIso();
const targets = only
  ? [getWatchTarget(db, only)].filter(Boolean)
  : (flag('all') ? all : all.filter((t) => t.enabled && (!t.nextRunAt || t.nextRunAt <= now)));

if (!targets.length) {
  console.log('没有到点的监控对象（--all 可以强制全跑）。');
  db.close();
  process.exit(0);
}

for (const target of targets) {
  const result = await runWatchTarget(db, target.id, {
    libraryDir: LIB, cookieFile: COOKIES, xhsCookieFile: XHS_COOKIES
  });
  console.log(JSON.stringify({ target: target.name || target.sourceId, ...result }));
}
db.close();
