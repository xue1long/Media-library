// 来源监控：按间隔巡检一个外部来源，把新条目（B站视频连同 AI 字幕）导进素材库。
// 三种来源容器（kind）：space = UP 主空间，album = 收藏夹（B站 / 小红书 / 抖音），board = 榜单（Midjourney 探索榜）。
// 只做编排：取列表或取快照 → 交给收藏夹同步器幂等入库 → 记状态。
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import {
  openDb, getWatchTarget, listWatchTargets, markWatchRun, setWatchProgress, resetStuckRuns, ensureCollection, localIso
} from './db.mjs';
import { syncAlbum, latestSnapshot, slugOf, ROOT } from '../tools/favorites/sync.mjs';
import { fetchSpaceVideos } from '../tools/favorites/platforms/bilibili.mjs';
import { resolvePlatform } from '../tools/favorites/platforms/index.mjs';
import { loadCookieHeader } from '../tools/favorites/cookies.mjs';
import { collectExplore } from '../tools/mj/collect-explore.ts';
import { importMj } from '../tools/import-mj.mjs';
import { createPools } from './pools.mjs';

export const KINDS = ['space', 'album', 'board'];

/** 榜只有一个（top feed），所以监控对象也只有一条；sourceId 同时是库内 origin.system 的值。 */
export const BOARD = {
  platform: 'midjourney',
  kind: 'board',
  sourceId: 'mj-explore',
  name: 'Midjourney 探索榜',
  collection: 'MJ 社区样本',
  url: 'https://www.midjourney.com/explore?tab=top'
};
const BOARD_PAGES = 4;
const BOARD_WINDOW_DAYS = 14;
const TAG_TIMEOUT = 30 * 60 * 1000;

const XHS_COLLECT = path.join(ROOT, 'tools', 'favorites', 'collect', 'xhs.py');
const TAG_SCRIPT = path.join(ROOT, 'tools', 'tag-bili.mjs');
const pools = createPools({ dir: path.join(ROOT, 'pools') });
// 抖音没有本仓库的采集器：产物由外部 CDP 采集脚本产出（要人工开着 Chrome），路径必须显式给。
// 每次读环境变量：测试与命令行会在运行中改它，模块加载时定死会读到旧值。
const douyinFavoritesPath = () => process.env.DOUYIN_FAVORITES || '';
const COLLECT_TIMEOUT = 10 * 60 * 1000;
// 刚采过的快照直接复用：连点「立即更新」不该把验证码撞满。
const SNAPSHOT_REUSE = 10 * 60 * 1000;

const SPACE_URL = /space\.bilibili\.com\/(\d+)/;
const MID_ONLY = /^\d{2,12}$/;

/** 「https://space.bilibili.com/30210365/video」或直接一串 mid → mid。 */
export function parseSpaceInput(input) {
  const text = String(input || '').trim();
  const byUrl = SPACE_URL.exec(text);
  if (byUrl) return byUrl[1];
  const bare = /^(?:mid:)?(\d{2,12})$/.exec(text);
  if (bare && MID_ONLY.test(bare[1])) return bare[1];
  return '';
}

export function spaceUrlOf(mid) {
  return 'https://space.bilibili.com/' + mid + '/video';
}

/** 巡检一个监控对象。取列表器 / 取快照 / 起 Python 都可注入（测试用）。 */
export async function runWatchTarget(db, id, {
  libraryDir, cookieFile, xhsCookieFile, maxPages = 10,
  fetchVideos = null, albumSnapshot = null, fetchDetail = null, spawnPython = null,
  collectBoard = null, tagBoard = null, importBoard = null, tagAfterImport = null,
  reuseMs = SNAPSHOT_REUSE, now = new Date()
} = {}) {
  const target = getWatchTarget(db, id);
  if (!target) return { error: '监控对象不存在' };
  const isBoard = target.kind === 'board';
  const plat = isBoard ? null : resolvePlatform(target.platform);
  if (!KINDS.includes(target.kind) || (!isBoard && !plat)) {
    const error = '不支持的来源：' + target.platform + '/' + target.kind;
    markWatchRun(db, id, { status: 'error', error, nextRunAt: nextAt(target, now) });
    return { error };
  }

  // 登录态是信任边界：没有就先别打接口（B站空间列表匿名一律 -412；小红书列表必须登录）。
  // 榜单不要登录（匿名接口 + Cloudflare 通行证由采集器自己拿）。
  const detailCookieFile = plat && plat.id === 'xiaohongshu' ? xhsCookieFile : cookieFile;
  if (!isBoard && target.kind === 'space' && !(cookieFile && loadCookieHeader(cookieFile, 'bilibili.com'))) {
    return failMissingLogin(db, target, now, '没有 B站 登录态（先跑 npm run sync:fav -- login --platform bilibili）');
  }
  if (!isBoard && plat.id === 'xiaohongshu' && !(xhsCookieFile && fs.existsSync(xhsCookieFile))) {
    return failMissingLogin(db, target, now, '没有小红书登录态（先跑 npm run sync:fav -- login）');
  }

  markWatchRun(db, id, { status: 'running' });
  try {
    const report = isBoard
      ? (await runBoardTarget(db, target, { libraryDir, collectBoard, tagBoard, importBoard }))
      : target.kind === 'space'
        ? (await runSpaceTarget(db, target, plat, {
          libraryDir, cookieFile, maxPages, fetchVideos, now, tagAfterImport
        }))
        : (await runAlbumTarget(db, target, plat, {
          libraryDir, detailCookieFile, albumSnapshot, fetchDetail, spawnPython, reuseMs, now, tagAfterImport
        }));
    const result = {
      ok: true,
      kind: target.kind,
      total: report.total, seen: report.seen, fresh: report.fresh,
      imported: report.imported, updated: report.updated,
      subtitleFetched: report.subtitleFetched, subtitleFailed: report.subtitleFailed,
      detailOpened: report.detailOpened, snapshot: report.snapshot,
      stale: report.stale || '',
      stoppedByRateLimit: report.stoppedByRateLimit,
      watermark: report.watermark
    };
    markWatchRun(db, id, {
      status: result.stoppedByRateLimit ? 'blocked' : 'ok',
      imported: result.imported,
      watermark: result.watermark,
      // stale 不是失败：数据照样入库了，只是提醒你抖音那份产物该重采了。
      error: result.stoppedByRateLimit ? '撞到风控，本轮提前收手' : (report.stale || null),
      nextRunAt: nextAt(target, now)
    });
    return result;
  } catch (err) {
    const message = String((err && err.message) || err);
    const blocked = /^blocked/.test(message) || /-352|-412|-104/.test(message)
      || /没有返回任何作业|Cloudflare|挑战/.test(message);
    markWatchRun(db, id, { status: blocked ? 'blocked' : 'error', error: message, nextRunAt: nextAt(target, now) });
    return { error: message, blocked };
  }
}

function failMissingLogin(db, target, now, error) {
  markWatchRun(db, target.id, { status: 'error', error, nextRunAt: nextAt(target, now) });
  return { error };
}

/** UP 主空间：列表按发布时间倒序，所以用「水位」判增，首次没有水位就全导。 */
async function runSpaceTarget(db, target, plat, { libraryDir, cookieFile, maxPages, fetchVideos, now, tagAfterImport = null }) {
  const cookieHeader = loadCookieHeader(cookieFile, 'bilibili.com');
  const fetcher = fetchVideos || ((mid, opts) => fetchSpaceVideos(mid, opts));
  const { notes, total, pages } = await fetcher(target.sourceId, { cookieHeader, maxPages });
  const fresh = target.watermark
    ? notes.filter((n) => n.published_at && n.published_at > target.watermark)
    : notes;
  const summary = {
    total, seen: notes.length, fresh: fresh.length, imported: 0, updated: 0,
    subtitleFetched: 0, subtitleFailed: 0, detailOpened: 0, snapshot: { pages },
    stoppedByRateLimit: false, watermark: maxTime(notes, target.watermark)
  };
  if (!fresh.length) return summary;
  ensureCollection(db, target.collection);
  const report = await syncAlbum({
    snapshot: {
      capturedAt: localIso(now),
      board: { id: 'up:' + target.sourceId, title: target.name || target.sourceId, noteCount: total || notes.length, hasMore: false },
      notes: fresh
    },
    libraryDir,
    album: {
      platform: 'bilibili',
      name: target.name || target.sourceId,
      source: 'up:' + target.sourceId,
      collection: target.collection,
      tags: target.tags && target.tags.length ? target.tags : ['B站'],
      originSlot: 'up',
      originExtra: { up: { mid: target.sourceId, name: target.name || '', spaceUrl: spaceUrlOf(target.sourceId) } }
    },
    platform: plat,
    subtitles: target.subtitles,
    subtitleGap: 800,
    cookieFile,
    gap: 350,
    reportDir: null,
    now,
    // 页面靠这个显示「47/93」：每 10 条回写一次进度。
    onProgress: (p) => { try { setWatchProgress(db, target.id, p); } catch { /* 进度写失败不影响入库 */ } }
  });
  return {
    ...summary,
    imported: report.imported, updated: report.updated,
    subtitleFetched: report.subtitleFetched, subtitleFailed: report.subtitleFailed.length,
    stoppedByRateLimit: report.stoppedByRateLimit,
    // 列表按发布时间倒序，提前停止时未处理的投稿更旧。保留原水位，重试时由同步器按来源 ID 去重。
    watermark: report.stoppedByRateLimit ? target.watermark : summary.watermark,
    stale: await tagImported(target, report, { tag: tagAfterImport, now })
  };
}

/**
 * 收藏夹：判增不看时间，看库里有没有这个 origin.id。
 * 收藏夹按「收藏时间」排序，把老视频收进来时发布时间可能比水位还旧——按发布时间判会永久漏掉。
 */
async function runAlbumTarget(db, target, plat, { libraryDir, detailCookieFile, albumSnapshot, fetchDetail, spawnPython, reuseMs, now, tagAfterImport = null }) {
  const album = {
    platform: plat.id,
    name: target.name || target.sourceId,
    source: target.sourceId,
    collection: target.collection,
    tags: target.tags && target.tags.length ? target.tags : [plat.label]
  };
  const acquired = albumSnapshot
    ? { snapshot: await albumSnapshot(album, plat), source: '注入' }
    : await acquireSnapshot(album, plat, { cookieFile: detailCookieFile, intervalHours: target.intervalHours, spawnPython, reuseMs });

  const known = knownOriginIds(db, plat.id);
  const notes = acquired.snapshot.notes || [];
  const fresh = notes.filter((n) => !known.has(plat.id + ':' + String(n.note_id || n.noteId || '')));
  const summary = {
    total: Number((acquired.snapshot.board && acquired.snapshot.board.noteCount) || notes.length) || notes.length,
    seen: notes.length, fresh: fresh.length, imported: 0, updated: 0,
    subtitleFetched: 0, subtitleFailed: 0, detailOpened: 0,
    snapshot: acquired.source, stale: acquired.stale || '',
    stoppedByRateLimit: false, watermark: maxTime(notes, '')
  };
  // 全量列表照样交给同步器（只补空、零写入），但详情页只给没入过库的条目开，且一轮有上限。
  ensureCollection(db, target.collection);
  const detailFetcher = detailFetcherFor(plat, known, {
    cookieFile: detailCookieFile, limit: target.detailLimit, inner: fetchDetail
  });
  const report = await syncAlbum({
    snapshot: acquired.snapshot,
    libraryDir,
    album,
    platform: plat,
    fetchDetail: detailFetcher,
    subtitles: Boolean(target.subtitles) && plat.id === 'bilibili',
    subtitleGap: 800,
    cookieFile: detailCookieFile,
    gap: 350,
    reportDir: null,
    now,
    onProgress: (p) => { try { setWatchProgress(db, target.id, p); } catch {} }
  });
  return {
    ...summary,
    imported: report.imported, updated: report.updated,
    subtitleFetched: report.subtitleFetched, subtitleFailed: report.subtitleFailed.length,
    detailOpened: detailFetcher ? detailFetcher.opened() : 0,
    stoppedByRateLimit: report.stoppedByRateLimit,
    stale: [summary.stale, await tagImported(target, report, { tag: tagAfterImport, now })].filter(Boolean).join('；')
  };
}

/**
 * 榜单（Midjourney 探索榜）：一轮 = 采集 → 打标（非致命）→ 导入，只导社区样本。
 * 判增不看时间：榜一天换几次、旧作业还会回榜，所以按「库里有没有这个 job.id」算。
 * 采集只跑固定的 4 页 / 14 天窗口（页面不暴露这两个参数，见 ADR 0022）。
 */
async function runBoardTarget(db, target, { libraryDir, collectBoard, tagBoard, importBoard }) {
  const workspace = path.join(libraryDir, 'mj-workspace');
  const known = knownOriginSystemIds(db, BOARD.sourceId);
  // 一轮三步，进度按阶段报（采集最久，打标按条数走，导入是一次成批）。
  const step = (done) => { try { setWatchProgress(db, target.id, { processed: done, total: 3, imported: 0 }); } catch {} };

  step(0);
  const collected = await (collectBoard || collectExplore)({
    root: workspace, pages: BOARD_PAGES, windowDays: BOARD_WINDOW_DAYS, skipIds: known, log: () => {}
  });

  step(1);
  let warning = '';
  try {
    await (tagBoard || spawnTag)(workspace);
  } catch (err) {
    // 打标是 LLM：挂掉不该连图都进不了库（与 tools/collect-mj.mjs 的分级一致）。
    warning = '打标失败（不影响入库）：' + String((err && err.message) || err);
  }

  step(2);
  const report = await (importBoard || importMj)({
    mjRoot: workspace, libraryDir, samplesOnly: true
  });
  const imported = report.samples.imported;
  return {
    total: collected.fetched, seen: collected.kept, fresh: imported, imported, updated: 0,
    subtitleFetched: 0, subtitleFailed: 0, detailOpened: 0,
    snapshot: 'explore', stale: warning, stoppedByRateLimit: false,
    watermark: collected.latest ? localIso(new Date(collected.latest)) : ''
  };
}

/** 打标走现成的脚本：它自带 .env 读取与重试，重写一份只会有两套口径。 */
function spawnTag(workspace) {
  const script = path.join(ROOT, 'tools', 'mj', 'tag-explore.mjs');
  return defaultSpawn(process.execPath, [script, '--root', workspace], {
    cwd: ROOT, timeoutMs: TAG_TIMEOUT, label: '打标脚本'
  });
}

/**
 * 入库即打标：只给本轮新入的条目补内容轴（--merge 保留平台与导入标签），失败不挡入库。
 * 只对池是 bili.json 的集合生效——打标脚本认的就是视频转录那份池。
 */
async function tagImported(target, report, { tag = null, now = new Date() } = {}) {
  if (!report || !report.imported || !report.importBatch) return '';
  if (pools.fileFor(target.collection) !== 'bili.json') return '';
  try {
    await (tag || spawnTagBili)(target, report, now);
    return '';
  } catch (err) {
    return '打标失败（不影响入库）：' + String((err && err.message) || err);
  }
}

/** 按批次号打标：只挑本轮新入、且没有内容域的条目，写库前留一份 dump。 */
function spawnTagBili(target, report, now) {
  const stamp = localIso(now).replace(/[:T]/g, '');
  return defaultSpawn(process.execPath, [
    TAG_SCRIPT, '--source', 'llm', '--only-missing', 'A', '--merge', '--no-vision',
    '--batch', report.importBatch, '--write',
    '--out', path.join(ROOT, 'reports', 'watch-tag-' + stamp + '.json'),
    '--dump', path.join(ROOT, '.tmp', 'watch-tag-' + stamp + '.jsonl')
  ], { cwd: ROOT, timeoutMs: TAG_TIMEOUT, label: '打标脚本' });
}

/** 每个 kind×平台的「取列表」：收藏夹三方各一条，空间只有 B站。 */
async function acquireSnapshot(album, plat, { cookieFile, intervalHours, spawnPython, reuseMs }) {
  if (plat.id === 'douyin') return douyinSnapshot(album, plat, intervalHours);
  if (plat.id === 'xiaohongshu') return xhsSnapshot(album, plat, { cookieFile, spawnPython, reuseMs });
  if (typeof plat.collectAlbum !== 'function') throw new Error('这个平台没有收藏夹取列表实现');
  const snapshot = await plat.collectAlbum(album);
  if (!snapshot || !snapshot.notes.length) throw new Error('收藏夹取不到内容（接口返回空）');
  return { snapshot, source: '接口' };
}

/** 抖音：只读采集仓库的产物，不自己起浏览器。产物太旧就在状态里写明要重采。 */
function douyinSnapshot(album, plat, intervalHours) {
  const file = douyinFavoritesPath();
  if (!file || !fs.existsSync(file)) {
    throw new Error('没有配置抖音收藏产物：设置 DOUYIN_FAVORITES=<douyin_favorites.json 路径>'
      + '（由外部采集脚本产出，本仓库不采抖音）');
  }
  const snapshot = plat.snapshotFromLocal(file, album.source);
  if (!snapshot) throw new Error('「' + album.source + '」不在抖音收藏产物里');
  const age = Date.now() - fs.statSync(file).mtimeMs;
  const limit = Math.max(1, Number(intervalHours) || 12) * 2 * 3600 * 1000;
  const stale = age > limit
    ? '抖音收藏产物已 ' + Math.round(age / 3600000) + ' 小时没更新，去采集仓库跑一次 douyin_favorites_collect.mjs'
    : '';
  return { snapshot, source: path.basename(file), stale };
}

/** 小红书：列表接口要站点签名，只能起采集器（headless Chrome + 登录态 cookie）把响应截下来。 */
async function xhsSnapshot(album, plat, { cookieFile, spawnPython, reuseMs = SNAPSHOT_REUSE }) {
  const reportsDir = path.join(ROOT, 'reports');
  const recent = latestSnapshot(album, reportsDir);
  if (recent && Date.now() - fs.statSync(recent).mtimeMs < reuseMs) {
    return { snapshot: JSON.parse(fs.readFileSync(recent, 'utf8')), source: path.basename(recent) };
  }
  const out = path.join(reportsDir, 'xhs-board-' + slugOf(album.name) + '-' + localIso(new Date()).slice(0, 10) + '.json');
  const python = process.env.PYTHON || (process.platform === 'win32' ? 'python' : 'python3');
  const args = [XHS_COLLECT, '--album', album.source, '--out', out];
  if (cookieFile) args.push('--cookies', cookieFile);
  const runner = spawnPython || defaultSpawn;
  const log = await runner(python, args, { cwd: ROOT, timeoutMs: COLLECT_TIMEOUT });
  if (!fs.existsSync(out)) throw new Error('小红书采集没产出快照：' + ((log && log.tail) || '').slice(-300));
  return { snapshot: JSON.parse(fs.readFileSync(out, 'utf8')), source: path.basename(out) };
}

function defaultSpawn(command, args, { cwd, timeoutMs, label = 'Python' }) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd, windowsHide: true });
    let tail = '';
    const grab = (chunk) => { tail = (tail + String(chunk)).slice(-1500); };
    if (child.stdout) child.stdout.on('data', grab);
    if (child.stderr) child.stderr.on('data', grab);
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error('采集脚本超时（超过 ' + Math.round(timeoutMs / 60000) + ' 分钟），已中止'));
    }, timeoutMs);
    if (timer.unref) timer.unref();
    child.on('error', (err) => {
      clearTimeout(timer);
      reject(new Error('起不来 ' + label + '：' + err.message + (label === 'Python' ? '（需要 pip install playwright）' : '')));
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code === 0) resolve({ code, tail });
      else reject(new Error('采集脚本退出码 ' + code + '：' + (tail.slice(-300) || '（没有输出）')));
    });
  });
}

/** 只给库里没有的条目开详情页，且一轮最多 limit 个（0 = 不限）。 */
function detailFetcherFor(plat, known, { cookieFile, limit, inner = null }) {
  const fetch = inner || plat.makeDetailFetcher({ cookieFile });
  if (!fetch) return null;
  let opened = 0;
  const fetchDetail = (note, boardId) => {
    if (known.has(plat.id + ':' + note.noteId)) return null;
    if (limit > 0 && opened >= limit) return null;
    opened += 1;
    return fetch(note, boardId);
  };
  fetchDetail.opened = () => opened;
  return fetchDetail;
}

function knownOriginIds(db, platformId) {
  const ids = new Set();
  const prefix = platformId + ':';
  for (const row of db.prepare('SELECT origin FROM assets').all()) {
    try {
      const origin = JSON.parse(row.origin || '{}');
      if (origin.id && String(origin.id).startsWith(prefix)) ids.add(origin.id);
    } catch { /* 坏 origin 当作没入过库 */ }
  }
  return ids;
}

/** 某个采集系统（origin.system）已经入过库的原始 id——榜单的判增依据。 */
function knownOriginSystemIds(db, system) {
  const ids = new Set();
  for (const row of db.prepare("SELECT origin FROM assets WHERE json_extract(origin, '$.system') = ?").all(system)) {
    try {
      const origin = JSON.parse(row.origin || '{}');
      if (origin.id) ids.add(String(origin.id));
    } catch { /* 坏 origin 当作没入过库 */ }
  }
  return ids;
}

function maxTime(notes, floor = '') {
  return notes.reduce((max, n) => {
    const time = n.published_at || n.publishedAt || '';
    return time > max ? time : max;
  }, floor || '');
}

function nextAt(target, now) {
  const hours = Math.max(1, Number(target.intervalHours) || 12);
  return localIso(new Date(now.getTime() + hours * 3600 * 1000));
}

/**
 * 服务端定时器：每分钟看一次有没有到点的监控对象，一次只跑一个。
 * 串行是有意的：小红书/抖音都要抢浏览器，并发只会一起撞风控。
 * 返回 stop()，供 startServer 关停时清理。
 */
export function startWatcher({ libraryDir, cookieFile, xhsCookieFile, tickMs = 60 * 1000, maxPages = 10, onLog = () => {} } = {}) {
  let running = false;
  let stopped = false;
  const tick = async () => {
    if (running || stopped) return;
    running = true;
    try {
      const db = openDb(libraryDir);
      let due = [];
      // 上一轮如果有对象卡在 running（进程被杀），先复位，否则它永远等不到下一次。
      try { const n = resetStuckRuns(db); if (n) onLog({ reset: n }); } catch {}
      try {
        const now = localIso();
        due = listWatchTargets(db).filter((t) => t.enabled && (!t.nextRunAt || t.nextRunAt <= now));
      } finally {
        db.close();
      }
      for (const target of due) {
        if (stopped) break;
        const db2 = openDb(libraryDir);
        try {
          const result = await runWatchTarget(db2, target.id, { libraryDir, cookieFile, xhsCookieFile, maxPages });
          onLog({ target: target.name || target.sourceId, ...result });
        } catch (err) {
          onLog({ target: target.name || target.sourceId, error: String((err && err.message) || err) });
        } finally {
          db2.close();
        }
      }
    } finally {
      running = false;
    }
  };
  const timer = setInterval(tick, tickMs);
  if (timer.unref) timer.unref();
  return { tick, stop() { stopped = true; clearInterval(timer); } };
}
