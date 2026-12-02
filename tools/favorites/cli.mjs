#!/usr/bin/env node
// 收藏夹同步的统一入口。子命令：
//
//   npm run sync:fav                    # = sync：吃最新快照入库（不开浏览器）
//   npm run sync:fav -- collect         # 采快照：小红书走浏览器，抖音读采集仓库的产物
//   npm run sync:fav -- login           # 导出登录态：小红书扫码、B站 从已登录 profile 导出
//   npm run sync:fav -- sync --platform bilibili --subtitles   # 顺带下 AI 字幕进正文
//   npm run sync:fav -- all             # 先采再导
//   npm run sync:fav -- sync --backfill # 补历史字段：只填空，不动 updatedAt（排序不被刷）
//
// 常用参数：--album <名字>  --platform xiaohongshu|douyin  --dry-run  --limit N
//           --gap 毫秒  --no-details  --no-download  --snapshot <文件>
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { ROOT, loadAlbums, selectAlbums, latestSnapshot, slugOf, syncAlbum } from './sync.mjs';
import { resolvePlatform } from './platforms/index.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const XHS_COLLECT = path.join(HERE, 'collect', 'xhs.py');
const BILI_LOGIN = path.join(HERE, 'collect', 'bili_login.py');
const DOUYIN_SOURCE = process.env.DOUYIN_FAVORITES
  || path.join('E:\\002-素材收集\\bilibili-subtitle-fetch', 'data', 'douyin_favorites.json');
/** 各平台的登录态文件：小红书和 B站 各一个，两者互不相干。放机器私有目录（服务端也读这里）。 */
const PRIVATE_DIR = process.env.PRIVATE_DIR || path.join(ROOT, '.local');
const COOKIE_FILES = {
  xiaohongshu: path.join(PRIVATE_DIR, 'xhs-cookies.txt'),
  bilibili: path.join(PRIVATE_DIR, 'bili-cookies.txt')
};

const argv = process.argv.slice(2);
const COMMANDS = ['login', 'collect', 'sync', 'all'];
const command = COMMANDS.includes(argv[0]) ? argv.shift() : 'sync';
const flag = (n) => argv.includes('--' + n);
const opt = (n, d) => {
  const i = argv.indexOf('--' + n);
  return i >= 0 ? argv[i + 1] : d;
};

function pickedAlbums() {
  const all = loadAlbums();
  const wanted = opt('album', '');
  const platformName = opt('platform', '');
  const picked = selectAlbums(all, wanted, platformName);
  if (!picked.length) {
    const names = all.map((a) => `${a.platform}/${a.name}`).join('、');
    console.error(wanted
      ? `albums.json 里没有匹配「${wanted}」的收藏夹。现有：${names}`
      : `albums.json 里没有启用的收藏夹${platformName ? '（平台 ' + platformName + '）' : ''}。现有：${names}`);
    process.exit(1);
  }
  return picked;
}

function runPython(script, extra = []) {
  const python = process.env.PYTHON || (process.platform === 'win32' ? 'python' : 'python3');
  const result = spawnSync(python, [script, ...extra], { stdio: 'inherit', cwd: ROOT });
  if (result.error) {
    console.error('起不来 Python：' + result.error.message + '\n需要 Playwright：pip install playwright（复用本机 Chrome，不必下载浏览器）');
    process.exit(1);
  }
  if (result.status !== 0) process.exit(result.status || 1);
}

function runXhsCollect() {
  const args = [XHS_COLLECT, '--albums', path.join(HERE, 'albums.json')];
  if (opt('album', '')) args.push('--album', opt('album', ''));
  if (opt('platform', '')) args.push('--platform', opt('platform', ''));
  if (flag('login')) args.push('--login');
  runPython(args.shift(), args);
}

function runBiliLogin() {
  // login 子命令就是「要登录态」：允许弹窗扫码，已登录则直接导出。
  runPython(BILI_LOGIN, ['--login']);
}

/** 不走浏览器的采集：抖音读采集仓库产物，B站直接调公开接口。两边都只产快照。 */
async function runSnapshotCollect(albums) {
  const douyinFile = DOUYIN_SOURCE;
  const summary = [];
  for (const album of albums) {
    const platform = resolvePlatform(album.platform);
    let snapshot = null;
    if (platform.collectAlbum) {
      snapshot = await platform.collectAlbum(album);
    } else if (platform.snapshotFromLocal) {
      if (!fs.existsSync(douyinFile)) {
        console.error('找不到抖音收藏产物：' + douyinFile
          + '\n用采集仓库跑一次（node scripts/douyin_favorites_collect.mjs），或用 DOUYIN_FAVORITES 指到别的文件。');
        continue;
      }
      snapshot = platform.snapshotFromLocal(douyinFile, album.source);
      if (!snapshot) {
        const folders = Object.keys(JSON.parse(fs.readFileSync(douyinFile, 'utf8')).folders || {});
        console.error(`「${album.name}」不在收藏产物里（现有：${folders.join('、')}）`);
        continue;
      }
    }
    if (!snapshot) {
      console.error(`「${album.name}」没采到内容（平台 ${platform.id}）`);
      continue;
    }
    const out = path.join(ROOT, 'reports', `${platform.snapshotPrefix}-${slugOf(album.name)}-${new Date().toISOString().slice(0, 10)}.json`);
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, JSON.stringify(snapshot, null, 2), 'utf8');
    summary.push({
      platform: platform.id, album: album.name, out, notes: snapshot.notes.length,
      withBody: snapshot.notes.filter((n) => n.body).length,
      withTime: snapshot.notes.filter((n) => n.published_at).length,
      withCover: snapshot.notes.filter((n) => n.cover).length
    });
  }
  console.log(JSON.stringify(summary, null, 2));
  if (!summary.length) process.exit(3);
}

async function runSync(albums) {
  const libraryDir = process.env.LIB_DIR || path.join(ROOT, 'library');
  const cookieOverride = opt('cookies', '');
  for (const album of albums) {
    const platform = resolvePlatform(album.platform);
    const snapshotPath = opt('snapshot', '') || latestSnapshot(album);
    if (!snapshotPath) {
      console.error(`「${album.name}」还没有快照。先跑：npm run sync:fav -- collect`);
      continue;
    }
    const report = await syncAlbum({
      snapshotPath, libraryDir, album, platform,
      dryRun: flag('dry-run'),
      backfill: flag('backfill'),
      details: !flag('no-details'),
      download: !flag('no-download'),
      limit: Number(opt('limit', '0')) || 0,
      gap: Number(opt('gap', '350')),
      subtitles: flag('subtitles'),
      subtitleGap: Number(opt('subtitle-gap', '800')),
      cookieFile: cookieOverride || COOKIE_FILES[platform.id] || '',
      reportDir: path.join(ROOT, 'reports')
    });
    console.log(JSON.stringify({
      platform: report.platform, album: report.album, snapshot: path.basename(snapshotPath),
      board: report.board, snapshotNotes: report.snapshotNotes,
      imported: report.imported, updated: report.updated, unchanged: report.unchanged,
      detailFetched: report.detailFetched, detailSkippedNoToken: report.detailSkippedNoToken,
      detailFailed: report.detailFailed.length,
      subtitleFetched: report.subtitleFetched, subtitleNone: report.subtitleNone,
      subtitleSkipped: report.subtitleSkipped, subtitleFailed: report.subtitleFailed.length,
      stoppedByRateLimit: report.stoppedByRateLimit,
      coverDownloaded: report.coverDownloaded, coverReused: report.coverReused,
      coverFailed: report.coverFailed.length, missingFromSnapshot: report.missingFromSnapshot.length,
      countCheck: report.countCheck, reportFile: report.reportFile
    }, null, 2));
    if (report.stoppedByRateLimit) {
      console.log('被风控中断（验证码）：等一会儿重跑同一条命令即可，已写的不会重写；也可以 --gap 4000 放慢。');
    }
  }
}

const picked = pickedAlbums();
const xhsAlbums = picked.filter((a) => a.platform === 'xiaohongshu');
const plainAlbums = picked.filter((a) => a.platform !== 'xiaohongshu');

if (command === 'login') {
  const biliAlbums = picked.filter((a) => a.platform === 'bilibili');
  if (!xhsAlbums.length && !biliAlbums.length) {
    console.error('login 只对小红书和 B站 有意义：抖音的收藏产物在采集仓库里，不需要登录这个工具。');
    process.exit(1);
  }
  if (xhsAlbums.length) { argv.push('--login'); runXhsCollect(); }
  if (biliAlbums.length) runBiliLogin();
} else if (command === 'collect') {
  if (xhsAlbums.length) runXhsCollect();
  if (plainAlbums.length) await runSnapshotCollect(plainAlbums);
} else if (command === 'all') {
  if (xhsAlbums.length) runXhsCollect();
  if (plainAlbums.length) await runSnapshotCollect(plainAlbums);
  await runSync(picked);
} else await runSync(picked);
