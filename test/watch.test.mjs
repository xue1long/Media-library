// 来源监控的验收：空间链接解析、监控对象增删改、按水位只导新视频、收藏夹按已知 origin.id 增量、
// 详情页限额、榜单（Midjourney 探索榜）的三步巡检、失败不连坐、老库迁移。
// 采集用假 fetcher（不联网），入库走真实 SQLite。
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  openDb, addWatchTarget, listWatchTargets, getWatchTarget, updateWatchTarget,
  removeWatchTarget, markWatchRun, setWatchProgress, resetStuckRuns, getAsset,
  watchStats, insertAsset, nextId, transaction, localIso, watchSourceIds, uploaderStats
} from '../server/db.mjs';
import { parseSpaceInput, spaceUrlOf, runWatchTarget } from '../server/watch.mjs';
import { noteFromSpace, signWbi, mixinKeyOf } from '../tools/favorites/platforms/bilibili.mjs';

const MID = '30210365';
const XHS_COOKIES = 'xhs-cookies.txt';
let tmp;
let libraryDir;

const video = (bvid, pub, desc = '') => ({
  bvid, title: '视频 ' + bvid, author: '某UP', pic: 'http://i1.example.com/' + bvid + '.jpg',
  created: Math.floor(Date.parse(pub) / 1000), description: desc
});

before(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-watch-'));
  libraryDir = path.join(tmp, 'library');
  // 造两个只有登录 cookie 的 jar，让 runWatchTarget 不因「没有登录态」提前返回。
  fs.mkdirSync(libraryDir, { recursive: true });
  fs.writeFileSync(path.join(libraryDir, 'bili-cookies.txt'),
    ['# Netscape HTTP Cookie File', '.bilibili.com\tTRUE\t/\tFALSE\t0\tSESSDATA\tfake'].join('\n') + '\n');
  fs.writeFileSync(path.join(libraryDir, XHS_COOKIES),
    ['# Netscape HTTP Cookie File', '.xiaohongshu.com\tTRUE\t/\tFALSE\t0\ta1\tfake'].join('\n') + '\n');
});

after(() => {
  // Windows 上 SQLite 的 -wal/-shm 偶尔还锁着目录；清理失败不该算测试失败。
  if (!tmp) return;
  try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); } catch { /* 交给系统临时目录 */ }
});

test('空间链接 → mid：完整链接、带后缀、裸数字都能认', () => {
  assert.equal(parseSpaceInput('https://space.bilibili.com/30210365'), '30210365');
  assert.equal(parseSpaceInput('https://space.bilibili.com/30210365/video?tid=0'), '30210365');
  assert.equal(parseSpaceInput(' 30210365 '), '30210365');
  assert.equal(parseSpaceInput('mid:30210365'), '30210365');
  assert.equal(parseSpaceInput('https://space.bilibili.com/'), '');
  assert.equal(parseSpaceInput('不是链接'), '');
  assert.equal(spaceUrlOf('30210365'), 'https://space.bilibili.com/30210365/video');
});

test('WBI 签名：参数排序、值里的 !\'()* 被剔掉、w_rid 是 32 位', () => {
  const mixin = 'ea1db124af3c7062474693fa704f4ff8';
  const q = signWbi({ mid: '1', ps: 30, pn: 1, order: 'pubdate' }, mixin, 1700000000);
  assert.match(q, /^mid=1&order=pubdate&pn=1&ps=30&wts=1700000000&w_rid=[0-9a-f]{32}$/);
  assert.equal(signWbi({ a: "x!y'z()*" }, mixin, 1).split('&')[0], 'a=xyz');
  assert.ok(mixinKeyOf({ data: { wbi_img: { img_url: 'https://x/7cd084941338484aae1ad9425b84077c.png', sub_url: 'https://x/4932caff0ff746eab6f01bf08b70ac45.png' } } }).length === 32);
  assert.equal(mixinKeyOf({}), '');
});

test('空间投稿 → 快照契约：简介进正文、发布时间从 created 转本地时间', () => {
  const note = noteFromSpace(video('BV1aaaaaaaa1', '2026-11-20T10:00:00', '这是一段简介'));
  assert.equal(note.note_id, 'BV1aaaaaaaa1');
  assert.equal(note.body, '这是一段简介');
  assert.match(note.published_at, /^2026-11-20T\d{2}:00:00$/);
  assert.equal(noteFromSpace({}), null);
});

test('监控对象：添加去重、改间隔、暂停、移除', () => {
  const db = openDb(libraryDir);
  const first = addWatchTarget(db, { sourceId: MID, name: '测试UP', intervalHours: 12 });
  assert.ok(first.target && first.target.id);
  assert.equal(first.target.enabled, true);
  const dup = addWatchTarget(db, { sourceId: MID });
  assert.match(dup.error, /已经在监控列表/);

  const changed = updateWatchTarget(db, first.target.id, { intervalHours: 6, subtitles: false });
  assert.equal(changed.intervalHours, 6);
  assert.equal(changed.subtitles, false);
  const paused = updateWatchTarget(db, first.target.id, { enabled: false });
  assert.equal(paused.enabled, false);
  assert.equal(listWatchTargets(db).length, 1);

  assert.equal(removeWatchTarget(db, first.target.id), true);
  assert.equal(listWatchTargets(db).length, 0);
  db.close();
});

test('巡检：首次全导、第二次只导水位之后的新视频', async () => {
  const db = openDb(libraryDir);
  const { target } = addWatchTarget(db, { sourceId: MID, name: '测试UP', collection: '视频转录' });
  let pages = [
    { notes: [
      { note_id: 'BV1old', title: '老视频', author: '某UP', is_video: true, cover: '', likes: '', collects: '', published_at: '2026-01-01T00:00:00', body: '老简介' },
      { note_id: 'BV1new', title: '新视频', author: '某UP', is_video: true, cover: '', likes: '', collects: '', published_at: '2026-06-01T00:00:00', body: '新简介' }
    ], total: 2, pages: 1 }
  ];
  let calls = 0;
  const fetchVideos = async () => { calls += 1; return pages[0]; };

  const first = await runWatchTarget(db, target.id, { libraryDir, cookieFile: path.join(libraryDir, 'bili-cookies.txt'), fetchVideos });
  assert.equal(first.fresh, 2, '首次没有水位，全导');
  assert.equal(first.imported, 2);
  assert.equal(first.watermark, '2026-06-01T00:00:00');

  let after = getWatchTarget(db, target.id);
  assert.equal(after.lastStatus, 'ok');
  assert.equal(after.lastImported, 2);
  assert.equal(after.watermark, '2026-06-01T00:00:00');
  assert.ok(after.nextRunAt > after.lastRunAt, '下次时间要往后排');

  // 第二次：多了一条更新的视频，只该导这一条。
  pages = [{ notes: [
    { note_id: 'BV1newest', title: '更新的视频', author: '某UP', is_video: true, cover: '', likes: '', collects: '', published_at: '2026-07-01T00:00:00', body: '' },
    ...pages[0].notes
  ], total: 3, pages: 1 }];
  const second = await runWatchTarget(db, target.id, { libraryDir, cookieFile: path.join(libraryDir, 'bili-cookies.txt'), fetchVideos });
  assert.equal(calls, 2);
  assert.equal(second.fresh, 1, '只处理水位之后的');
  assert.equal(second.imported, 1);
  assert.equal(second.watermark, '2026-07-01T00:00:00');

  // 没有新视频时：不写库，但状态与下次时间照样更新。
  const third = await runWatchTarget(db, target.id, { libraryDir, cookieFile: path.join(libraryDir, 'bili-cookies.txt'), fetchVideos });
  assert.equal(third.fresh, 0);
  assert.equal(third.imported, 0);
  after = getWatchTarget(db, target.id);
  assert.equal(after.lastStatus, 'ok');

  const db2 = openDb(libraryDir);
  const row = getAsset(db2, db2.prepare("SELECT id FROM assets WHERE origin LIKE '%bilibili:BV1newest%'").get().id);
  assert.equal(row.collection, '视频转录');
  assert.equal(row.origin.up.mid, MID, '来源里要记清楚是哪个 UP 主');
  assert.equal(row.origin.up.spaceUrl, spaceUrlOf(MID));
  assert.match(row.source, /BV1newest$/);
  db2.close();
});

test('空间巡检：字幕风控中断后保留水位，重试同一批补齐且不重复', async (t) => {
  const db = openDb(libraryDir);
  t.after(() => db.close());
  const { target } = addWatchTarget(db, { sourceId: '556', name: '风控重试' });
  const previous = '2026-06-01T00:00:00';
  markWatchRun(db, target.id, { status: 'ok', watermark: previous });
  const notes = Array.from({ length: 6 }, (_, i) => ({
    note_id: 'BV1retry' + i, title: '投稿 ' + i, is_video: true, cover: '', body: '简介',
    published_at: '2026-06-0' + (7 - i) + 'T00:00:00'
  }));
  let blocked = true;
  t.mock.method(globalThis, 'fetch', async () => Response.json(blocked ? { code: -412 } : { code: 0, data: {} }));
  const run = () => runWatchTarget(db, target.id, {
    libraryDir, cookieFile: path.join(libraryDir, 'bili-cookies.txt'),
    fetchVideos: async () => ({ notes, total: notes.length, pages: 1 }),
    tagAfterImport: async () => {}
  });

  const first = await run();
  assert.equal(first.stoppedByRateLimit, true);
  assert.equal(first.imported, 4);
  assert.equal(first.watermark, previous);
  assert.equal(getWatchTarget(db, target.id).lastStatus, 'blocked');
  assert.equal(getWatchTarget(db, target.id).watermark, previous);

  blocked = false;
  const retry = await run();
  assert.equal(retry.stoppedByRateLimit, false);
  assert.equal(retry.imported, 2);
  assert.equal(getWatchTarget(db, target.id).lastStatus, 'ok');
  assert.equal(getWatchTarget(db, target.id).watermark, notes[0].published_at);
  const rows = db.prepare(`
    SELECT json_extract(origin, '$.id') AS originId FROM assets
    WHERE json_extract(origin, '$.up.mid') = ? ORDER BY originId
  `).all(target.sourceId);
  assert.deepEqual(rows.map(row => row.originId), notes.map(note => 'bilibili:' + note.note_id));
  assert.equal((await run()).fresh, 0);
});

test('已经在库里的视频不重复导入，且不覆盖它原来的来源（收藏夹）', async () => {
  const db = openDb(libraryDir);
  const { target } = addWatchTarget(db, { sourceId: '555', name: '重复测试', collection: '视频转录' });

  // 先当作「从收藏夹同步进来」的一条：origin 里带着 album。
  const { insertAsset, nextId, transaction } = await import('../server/db.mjs');
  const assetId = nextId(db);
  transaction(db, () => insertAsset(db, {
    id: assetId, title: '收藏夹里的同一个视频', type: 'doc', collection: '视频转录', tags: ['B站'],
    ext: 'MD', dims: '—', bytes: 0, createdAt: '2026-06-02T00:00:00', updatedAt: '2026-06-02T00:00:00',
    author: '某UP', uses: 0, favorite: false, status: 'ready', version: 'v1', desc: 'B站 · 视频',
    source: 'https://www.bilibili.com/video/BV1dup1', credit: '某UP · B站', license: 'x',
    frames: [], thumb: 'none', body: '已有的正文',
    origin: {
      system: 'bili-fav', id: 'bilibili:BV1dup1', platform: 'bilibili',
      album: { id: '3745603465', title: '教程', noteCount: 747 },
      path: '', files: [], thumbs: [], missing: false
    },
    importBatch: 'bili-fav-教程-2026-11-30', dirty: [], deletedAt: null, schemaVersion: 1
  }));

  const fetchVideos = async () => ({
    notes: [{ note_id: 'BV1dup1', title: '收藏夹里的同一个视频', author: '某UP', is_video: true, cover: '', likes: '', collects: '', published_at: '2026-06-01T00:00:00', body: '简介' }],
    total: 1, pages: 1
  });
  const result = await runWatchTarget(db, target.id, { libraryDir, cookieFile: path.join(libraryDir, 'bili-cookies.txt'), fetchVideos });
  assert.equal(result.fresh, 1, '水位为空时会走到导入器');
  assert.equal(result.imported, 0, '库里已有（origin.id 相同）就不能再插一条');

  const row = getAsset(db, assetId);
  assert.equal(row.origin.id, 'bilibili:BV1dup1');
  assert.equal(row.origin.album.title, '教程', '原来的收藏夹边界必须保留');
  assert.equal(row.origin.up.mid, '555', '同时记上这次是哪个 UP 主命中的');
  assert.equal(row.body, '已有的正文', '已有正文不被简介顶掉');

  const dupCount = db.prepare("SELECT COUNT(*) c FROM assets WHERE origin LIKE '%bilibili:BV1dup1%'").get().c;
  assert.equal(dupCount, 1, '全库不能出现两条同一个 bvid');
  db.close();
});

test('巡检失败：记 error 并排下次，不把整批带崩', async () => {
  const db = openDb(libraryDir);
  const { target } = addWatchTarget(db, { sourceId: '999', name: '会失败的UP' });
  const result = await runWatchTarget(db, target.id, {
    libraryDir, cookieFile: path.join(libraryDir, 'bili-cookies.txt'),
    fetchVideos: async () => { throw new Error('blocked -412 request was banned'); }
  });
  assert.equal(result.blocked, true);
  const after = getWatchTarget(db, target.id);
  assert.equal(after.lastStatus, 'blocked');
  assert.match(after.lastError, /-412/);
  assert.ok(after.nextRunAt, '失败也要排下次，不能一直卡在到点状态');
  db.close();
});

test('运行中写进度，卡死的 running 会被复位', () => {
  const db = openDb(libraryDir);
  const { target } = addWatchTarget(db, { sourceId: '777', name: '进度测试' });
  markWatchRun(db, target.id, { status: 'running' });
  assert.equal(getWatchTarget(db, target.id).lastStatus, 'running');

  setWatchProgress(db, target.id, { processed: 30, total: 93, imported: 12 });
  const mid = getWatchTarget(db, target.id);
  assert.equal(mid.progress.total, 93);
  assert.equal(mid.progress.processed, 30);

  const reset = resetStuckRuns(db);
  assert.ok(reset >= 1);
  const after = getWatchTarget(db, target.id);
  assert.equal(after.lastStatus, 'error');
  assert.match(after.lastError, /中途退出/);
  assert.equal(after.progress, null, '复位时清掉残留进度');
  assert.ok(after.nextRunAt, '复位后要能排下一次');
  db.close();
});

test('没有登录态时直接报错，不打接口', async () => {
  const dryLib = path.join(tmp, 'library-nologin');
  fs.mkdirSync(dryLib, { recursive: true });
  const db = openDb(dryLib);
  const { target } = addWatchTarget(db, { sourceId: MID });
  let called = false;
  const result = await runWatchTarget(db, target.id, {
    libraryDir: dryLib, cookieFile: path.join(dryLib, 'bili-cookies.txt'),
    fetchVideos: async () => { called = true; return { notes: [], total: 0, pages: 0 }; }
  });
  assert.match(result.error, /登录态/);
  assert.equal(called, false);
  assert.equal(getWatchTarget(db, target.id).lastStatus, 'error');
  db.close();
});

test('markWatchRun：水位只进不退', () => {
  const db = openDb(libraryDir);
  const { target } = addWatchTarget(db, { sourceId: '123', name: '水位测试' });
  markWatchRun(db, target.id, { status: 'ok', watermark: '2026-06-01T00:00:00' });
  markWatchRun(db, target.id, { status: 'ok', watermark: '2026-01-01T00:00:00' });
  assert.equal(getWatchTarget(db, target.id).watermark, '2026-06-01T00:00:00');
  db.close();
});

test('监控对象：同一平台的「空间」和「收藏夹」各占一个对象（kind 进唯一键）', () => {
  const db = openDb(libraryDir);
  // B站 的 mid 和收藏夹 fid 都是数字：只按 (platform, sourceId) 唯一会把它们判成重复。
  const space = addWatchTarget(db, { platform: 'bilibili', kind: 'space', sourceId: '7777777', name: '空间' });
  const album = addWatchTarget(db, { platform: 'bilibili', kind: 'album', sourceId: '7777777', name: '收藏夹' });
  assert.ok(space.target.id, '同 id 的空间对象能加');
  assert.ok(album.target.id, '同 id 的收藏夹对象也能加');
  assert.equal(album.target.kind, 'album');
  const dup = addWatchTarget(db, { platform: 'bilibili', kind: 'album', sourceId: '7777777' });
  assert.match(dup.error, /已经在监控列表/);
  removeWatchTarget(db, space.target.id);
  removeWatchTarget(db, album.target.id);
  db.close();
});

test('收藏夹巡检：只给库里没有的条目开详情页，新收藏的老内容也不会漏', async () => {
  const db = openDb(libraryDir);
  const { target } = addWatchTarget(db, {
    platform: 'xiaohongshu', kind: 'album', sourceId: 'board-abc', name: '增量测试专辑',
    collection: '视频转录', tags: ['小红书']
  });
  const note = (id, pub) => ({
    note_id: id, xsec_token: 'tok-' + id, title: '笔记 ' + id, author: '作者',
    is_video: false, cover: '', likes: '1', collects: '2', published_at: pub
  });
  let notes = [note('n1', '2026-01-01T00:00:00'), note('n2', '2026-02-01T00:00:00')];
  const albumSnapshot = async () => ({
    capturedAt: '2026-03-01T00:00:00',
    board: { id: 'board-abc', title: '增量测试专辑', noteCount: notes.length },
    notes
  });
  const opened = [];
  const fetchDetail = async (n) => { opened.push(n.noteId); return { desc: '正文 ' + n.noteId, tags: ['话题'] }; };
  const options = { libraryDir, xhsCookieFile: path.join(libraryDir, XHS_COOKIES), albumSnapshot, fetchDetail };

  const first = await runWatchTarget(db, target.id, options);
  assert.equal(first.imported, 2);
  assert.equal(first.detailOpened, 2);
  assert.deepEqual(opened, ['n1', 'n2'], '两条新笔记各开一次详情页');
  assert.equal(first.watermark, '2026-02-01T00:00:00', '收藏夹的水位只用来展示最新一条的时间');

  // 新收藏了一条「发布时间比水位还老」的笔记：收藏夹按收藏时间排，这条也必须导进来。
  notes = [note('n0', '2025-06-01T00:00:00'), ...notes];
  opened.length = 0;
  const second = await runWatchTarget(db, target.id, options);
  assert.equal(second.fresh, 1, '判增靠库里有没有这个 origin.id，不看发布时间');
  assert.equal(second.imported, 1);
  assert.equal(second.detailOpened, 1);
  assert.deepEqual(opened, ['n0'], '已经在库里的两条不再开详情页');

  const row = db.prepare("SELECT * FROM assets WHERE origin LIKE '%xiaohongshu:n0%'").get();
  assert.ok(row, '新收藏的老笔记进库了');
  assert.equal(row.collection, '视频转录');
  assert.equal(row.body, '正文 n0', '正文来自详情页');
  assert.equal(JSON.parse(row.origin).album.id, 'board-abc', '收藏夹边界记在 origin.album');
  db.close();
});

test('收藏夹巡检：每轮开详情页有上限，超出的直接标 index-only（不回头补）', async () => {
  const db = openDb(libraryDir);
  const { target } = addWatchTarget(db, {
    platform: 'xiaohongshu', kind: 'album', sourceId: 'board-limit', name: '限额测试专辑', detailLimit: 2
  });
  const notes = ['l1', 'l2', 'l3', 'l4', 'l5'].map((id) => ({
    note_id: id, xsec_token: 'tok-' + id, title: '笔记 ' + id, author: '作者',
    is_video: false, cover: '', likes: '', collects: '', published_at: '2026-01-0' + id.slice(1) + 'T00:00:00'
  }));
  let calls = 0;
  const options = {
    libraryDir,
    xhsCookieFile: path.join(libraryDir, XHS_COOKIES),
    albumSnapshot: async () => ({ board: { id: 'board-limit', title: '限额测试专辑', noteCount: 5 }, notes }),
    fetchDetail: async (n) => { calls += 1; return { desc: '正文 ' + n.noteId }; }
  };

  const first = await runWatchTarget(db, target.id, options);
  assert.equal(first.imported, 5, '元数据全进库');
  assert.equal(first.detailOpened, 2, '详情页受 detailLimit 限制');
  assert.equal(calls, 2);
  const bodyless = db.prepare(
    "SELECT COUNT(*) c FROM assets WHERE origin LIKE '%xiaohongshu:l%' AND (body IS NULL OR body = '') AND status = 'index-only'"
  ).get().c;
  assert.equal(bodyless, 3, '没开详情页的标 index-only');

  const second = await runWatchTarget(db, target.id, options);
  assert.equal(second.imported, 0);
  assert.equal(second.detailOpened, 0, '已入过库的条目不再回头补详情页');
  db.close();
});

test('收藏夹巡检：入库后只给本轮新入的条目补内容轴，打标失败不挡入库', async () => {
  const db = openDb(libraryDir);
  const { target } = addWatchTarget(db, {
    platform: 'xiaohongshu', kind: 'album', sourceId: 'board-tag', name: '打标测试专辑',
    collection: '视频转录', tags: ['小红书']
  });
  const note = (id) => ({
    note_id: id, xsec_token: 'tok-' + id, title: '笔记 ' + id, author: '作者',
    is_video: false, cover: '', likes: '', collects: '', published_at: '2026-04-' + id.slice(1) + 'T00:00:00'
  });
  const notes = [note('t1'), note('t2')];
  const albumSnapshot = async () => ({ board: { id: 'board-tag', title: '打标测试专辑', noteCount: notes.length }, notes });
  const tagged = [];
  const tagAfterImport = async (t, report) => {
    tagged.push({ collection: t.collection, batch: report.importBatch, imported: report.imported });
  };
  const options = {
    libraryDir, xhsCookieFile: path.join(libraryDir, XHS_COOKIES), albumSnapshot, tagAfterImport,
    now: new Date('2026-04-05T10:00:00')
  };

  const first = await runWatchTarget(db, target.id, options);
  assert.equal(first.imported, 2);
  assert.equal(tagged.length, 1, '导入完成后补一步打标');
  assert.equal(tagged[0].collection, '视频转录');
  assert.equal(tagged[0].imported, 2);
  assert.match(tagged[0].batch, /-2026-04-05$/, '打标按本轮批次号挑人');
  assert.equal(first.stale, '', '打标成功不写警告');

  const second = await runWatchTarget(db, target.id, options);
  assert.equal(second.imported, 0);
  assert.equal(tagged.length, 1, '没有新入就不打标');

  // 打标抛错：入库照旧算成功，状态里留一条警告。
  notes.push(note('t3'));
  const third = await runWatchTarget(db, target.id, {
    ...options, tagAfterImport: async () => { throw new Error('网关 502'); }
  });
  assert.equal(third.imported, 1);
  assert.equal(third.stale, '打标失败（不影响入库）：网关 502');
  const state = getWatchTarget(db, target.id);
  assert.equal(state.lastStatus, 'ok', '打标失败不改变巡检状态');
  assert.equal(state.lastImported, 1);

  // 集合的池不是 bili.json（如 AI 生图参考）→ 跳过打标，不拿视频池乱打。
  const other = addWatchTarget(db, {
    platform: 'xiaohongshu', kind: 'album', sourceId: 'board-other', name: '别的集合',
    collection: 'AI 生图参考'
  });
  const fourth = await runWatchTarget(db, other.target.id, {
    ...options,
    albumSnapshot: async () => ({ board: { id: 'board-other', title: '别的集合', noteCount: 1 }, notes: [note('o1')] })
  });
  assert.equal(fourth.imported, 1);
  assert.equal(tagged.length, 1, '池不对的集合不触发打标');
  db.close();
});

test('抖音收藏夹：产物文件不在就报错；产物过期照样入库但写明要重采', async () => {
  const db = openDb(libraryDir);
  const missing = path.join(tmp, 'no-douyin.json');
  const old = process.env.DOUYIN_FAVORITES;
  try {
    process.env.DOUYIN_FAVORITES = missing;
    const gone = addWatchTarget(db, { platform: 'douyin', kind: 'album', sourceId: '教程', name: '抖音教程' });
    const failed = await runWatchTarget(db, gone.target.id, { libraryDir });
    assert.match(failed.error, /没有配置抖音收藏产物|找不到抖音收藏产物/);
    assert.equal(getWatchTarget(db, gone.target.id).lastStatus, 'error');
    removeWatchTarget(db, gone.target.id);

    // 产物存在但 5 天没更新（阈值 = 间隔 12h × 2）：照样入库，状态里提醒去重采。
    const file = path.join(tmp, 'douyin.json');
    fs.writeFileSync(file, JSON.stringify({
      collected_at: '2026-11-01T00:00:00',
      folders: {
        教程: {
          total: 1,
          items: [{ aweme_id: '7400000000000000001', desc: '抖音简介\n#话题', author: '某作者', is_image: false, cover_url: '', create_time: 1760000000 }]
        }
      }
    }));
    const past = new Date(Date.now() - 5 * 24 * 3600 * 1000);
    fs.utimesSync(file, past, past);
    process.env.DOUYIN_FAVORITES = file;

    const { target } = addWatchTarget(db, { platform: 'douyin', kind: 'album', sourceId: '教程', name: '抖音教程', intervalHours: 12 });
    const result = await runWatchTarget(db, target.id, { libraryDir });
    assert.equal(result.imported, 1, '产物里的条目照常入库');
    assert.match(result.stale, /小时没更新/);
    const after = getWatchTarget(db, target.id);
    assert.equal(after.lastStatus, 'ok', '过期不是失败');
    assert.match(after.lastError, /没更新/);
  } finally {
    if (old === undefined) delete process.env.DOUYIN_FAVORITES;
    else process.env.DOUYIN_FAVORITES = old;
    db.close();
  }
});

test('小红书收藏夹：采集器超时记 error 并排下次，状态不留成运行中', async () => {
  const db = openDb(libraryDir);
  const { target } = addWatchTarget(db, {
    platform: 'xiaohongshu', kind: 'album', sourceId: 'board-timeout', name: '超时测试收藏夹'
  });
  const result = await runWatchTarget(db, target.id, {
    libraryDir,
    xhsCookieFile: path.join(libraryDir, XHS_COOKIES),
    reuseMs: 0,
    spawnPython: async () => { throw new Error('采集脚本超时（超过 10 分钟），已中止'); }
  });
  assert.match(result.error, /超时/);
  const after = getWatchTarget(db, target.id);
  assert.equal(after.lastStatus, 'error');
  assert.equal(after.progress, null);
  assert.ok(after.nextRunAt, '失败也要排下次');
  db.close();
});

test('老库迁移：补 kind / detailLimit 列，唯一索引改成三列', async () => {  const { DatabaseSync } = await import('node:sqlite');
  const legacy = path.join(tmp, 'library-legacy');
  fs.mkdirSync(legacy, { recursive: true });
  const raw = new DatabaseSync(path.join(legacy, 'atlas.sqlite'));
  raw.exec(`
    CREATE TABLE watch_targets (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      platform TEXT NOT NULL DEFAULT 'bilibili',
      sourceId TEXT NOT NULL,
      name TEXT NOT NULL DEFAULT '',
      collection TEXT NOT NULL DEFAULT '视频转录',
      tags TEXT NOT NULL DEFAULT '[]',
      intervalHours INTEGER NOT NULL DEFAULT 12,
      subtitles INTEGER NOT NULL DEFAULT 1,
      enabled INTEGER NOT NULL DEFAULT 1,
      watermark TEXT,
      nextRunAt TEXT,
      lastRunAt TEXT,
      lastStatus TEXT NOT NULL DEFAULT 'idle',
      lastError TEXT,
      lastImported INTEGER NOT NULL DEFAULT 0,
      createdAt TEXT NOT NULL DEFAULT ''
    );
    CREATE UNIQUE INDEX idx_watch_unique ON watch_targets(platform, sourceId);
    INSERT INTO watch_targets (platform, sourceId, name) VALUES ('bilibili', '30210365', '老对象');
  `);
  raw.close();

  const db = openDb(legacy);
  const row = db.prepare('SELECT * FROM watch_targets').get();
  assert.equal(row.kind, 'space', '老数据默认当空间监控');
  assert.equal(row.detailLimit, 50, '老数据补上详情页默认上限');
  const cols = db.prepare("PRAGMA index_info('idx_watch_unique')").all().map((r) => r.name).join(',');
  assert.equal(cols, 'platform,kind,sourceId');
  const both = addWatchTarget(db, { platform: 'bilibili', kind: 'album', sourceId: '30210365' });
  assert.ok(both.target && both.target.id, '迁移后同 id 的收藏夹对象不再撞老的空间对象');
  db.close();
});

test('监控统计：按来源边界数条数，回收站不算，正文非空才算', () => {
  const dir = path.join(tmp, 'library-stats');
  fs.mkdirSync(dir, { recursive: true });
  const db = openDb(dir);
  const addAsset = (originId, origin, body = null, deletedAt = null) => {
    const id = nextId(db);
    transaction(db, () => insertAsset(db, {
      id, title: originId, type: 'doc', collection: '视频转录', tags: [], ext: 'MD', dims: '—', bytes: 0,
      createdAt: '2026-12-01T00:00:00', updatedAt: '2026-12-01T00:00:00', lastUsed: null, publishedAt: null,
      author: '', uses: 0, favorite: false, status: body ? 'ready' : 'index-only', version: 'v1',
      pages: null, duration: null, desc: '', source: '', prompt: null, credit: '', license: '',
      art: null, frames: [], src: null, colour: null, thumb: 'none', body,
      origin: { id: originId, ...origin }, importBatch: 'test', dirty: [], deletedAt, schemaVersion: 1
    }));
    return id;
  };
  // 这个 UP 主：两条，一条有正文
  addAsset('bilibili:BV1a', { platform: 'bilibili', up: { mid: '900' } }, '正文 A');
  addAsset('bilibili:BV1b', { platform: 'bilibili', up: { mid: '900' } });
  // 别的 UP 主：不能串到上面那个对象里
  addAsset('bilibili:BV2a', { platform: 'bilibili', up: { mid: '901' } }, '正文 B');
  // 收藏夹：一条正常、一条在回收站、一条同名但属于别的平台
  addAsset('xiaohongshu:n1', { platform: 'xiaohongshu', album: { id: 'board-stat' } }, '正文 C');
  addAsset('xiaohongshu:n2', { platform: 'xiaohongshu', album: { id: 'board-stat' } }, null, '2026-12-01T01:00:00');
  addAsset('douyin:d1', { platform: 'douyin', album: { id: 'board-stat' } }, '正文 D');

  const space = addWatchTarget(db, { platform: 'bilibili', kind: 'space', sourceId: '900', name: '空间' }).target;
  const album = addWatchTarget(db, { platform: 'xiaohongshu', kind: 'album', sourceId: 'board-stat', name: '专辑' }).target;
  const empty = addWatchTarget(db, { platform: 'douyin', kind: 'album', sourceId: '没有这个夹子', name: '空' }).target;

  const stats = watchStats(db, [space, album, empty]);
  assert.deepEqual(stats.get(space.id), { assets: 2, withBody: 1, withPrompt: 0 }, '只数这个 mid 的，别的 UP 不算');
  assert.deepEqual(stats.get(album.id), { assets: 1, withBody: 1, withPrompt: 0 }, '回收站不算；正文非空才算');
  assert.deepEqual(stats.get(empty.id), { assets: 0, withBody: 0, withPrompt: 0 }, '没东西的来源给零，不是 undefined');
  db.close();
});

test('创作者卡片：一个平台一份、按 UP 归堆（改过名并成一张）、bvid 只给 B站', () => {
  const dir = path.join(tmp, 'library-uploaders');
  fs.mkdirSync(dir, { recursive: true });
  const db = openDb(dir);
  const add = (originId, platform, author, publishedAt, body = null, extra = {}, collection = '视频转录', deletedAt = null) => {
    const id = nextId(db);
    transaction(db, () => insertAsset(db, {
      id, title: originId, type: 'doc', collection, tags: [], ext: 'MD', dims: '—', bytes: 0,
      createdAt: '2026-12-01T00:00:00', updatedAt: '2026-12-01T00:00:00', lastUsed: null, publishedAt,
      author, uses: 0, favorite: false, status: 'ready', version: 'v1', pages: null, duration: null,
      desc: '', source: '', prompt: null, credit: '', license: '', art: null, frames: [], src: null,
      colour: null, thumb: 'none', body,
      origin: { id: originId, platform, ...extra }, importBatch: 'test', dirty: [], deletedAt, schemaVersion: 1
    }));
  };
  // 甲：四条，mid 只有中途那条带；UP 改过名，两种 author 字符串要并成一张卡
  add('bilibili:BV1new', 'bilibili', '甲', '2026-11-01T10:00:00');
  add('bilibili:BV1mid', 'bilibili', '甲', '2026-01-01T10:00:00', '正文', { up: { mid: '777' } });
  add('bilibili:BV1old', 'bilibili', '甲', '2025-01-01T10:00:00', '正文');
  add('bilibili:BV1renamed', 'bilibili', '甲·改名', '2026-02-01T10:00:00', '正文', { up: { mid: '777' } });
  // 乙：一条；别的集合里同名的素材不算进来
  add('bilibili:BV2a', 'bilibili', '乙', '2026-05-01T10:00:00', '正文');
  add('bilibili:BV2b', 'bilibili', '乙', '2026-06-01T10:00:00', '正文', {}, '别的集合');
  // 非 B站 / 回收站 / 空作者：都不进作者卡片（space 监控只有 B站）
  add('douyin:d1', 'douyin', '丙', '2026-05-01T10:00:00', '正文');
  add('xiaohongshu:n1', 'xiaohongshu', '丁', '2026-05-01T10:00:00', '正文');
  add('bilibili:BV3a', 'bilibili', '戊', '2026-05-01T10:00:00', '正文', {}, '视频转录', '2026-05-02T10:00:00');
  add('bilibili:BV3b', 'bilibili', '', '2026-05-01T10:00:00', '正文');

  const list = uploaderStats(db, '视频转录');
  assert.deepEqual(list.map((u) => u.author), ['甲', '乙'], '只列 B站、排除回收站/空作者/别的集合，按视频数倒序');
  assert.deepEqual(list[0], {
    author: '甲', mid: '777', bvid: 'BV1new', assets: 4, withBody: 3,
    first: '2025-01-01T10:00:00', last: '2026-11-01T10:00:00'
  }, '改过名的同一个 mid 并成一张卡（名字取最新那条），mid/bvid 用来判定和解析');
  assert.equal(list[1].mid, '', '没有 mid 的作者照样列出来');
  // 小红书 / 抖音同一个口径：按名字归堆；bvid 只对 B站 有意义，这里留空。
  const douyin = uploaderStats(db, '视频转录', 'douyin');
  assert.deepEqual(douyin.map((u) => [u.author, u.assets, u.bvid]), [['丙', 1, '']], '抖音作者按名字归堆，不给 bvid');
  assert.deepEqual(uploaderStats(db, '视频转录', 'xiaohongshu').map((u) => u.author), ['丁']);
  assert.deepEqual(uploaderStats(db, '视频转录', 'weibo'), [], '不认识的平台给空表');
  db.close();
});

/** 造一条「榜单采进来的样本」：origin.system = mj-explore，origin.id 就是作业 id。 */
function addBoardSample(db, jobId, prompt = null) {
  const id = nextId(db);
  transaction(db, () => insertAsset(db, {
    id, title: jobId, type: 'image', collection: 'MJ 社区样本', tags: [], ext: 'WEBP', dims: '1024 × 1024', bytes: 0,
    createdAt: '2026-11-01T00:00:00', updatedAt: '2026-11-01T00:00:00', lastUsed: null, publishedAt: null,
    author: '', uses: 0, favorite: false, status: 'ready', version: 'v1', pages: null, duration: null,
    desc: '', source: 'https://www.midjourney.com/explore?tab=top', prompt, credit: '', license: '',
    art: null, frames: [0], src: null, colour: null, thumb: 'ready',
    origin: { system: 'mj-explore', id: jobId, files: [], thumbs: [], missing: false },
    importBatch: 'mj-test', dirty: [], deletedAt: null, schemaVersion: 1
  }));
  return id;
}

test('榜单巡检：一轮采集 → 打标 → 只导样本，库里已有的作业交给采集器跳过下载', async () => {
  const db = openDb(libraryDir);
  addBoardSample(db, 'known-1', '已经在库的提示词');
  const { target } = addWatchTarget(db, {
    platform: 'midjourney', kind: 'board', sourceId: 'mj-explore',
    name: 'Midjourney 探索榜', collection: 'MJ 社区样本', intervalHours: 24
  });

  let collectOpts = null;
  let taggedWorkspace = '';
  let importOpts = null;
  const latest = Date.parse('2026-11-30T10:00:00+08:00');
  const result = await runWatchTarget(db, target.id, {
    libraryDir,
    collectBoard: async (opts) => { collectOpts = opts; return { fetched: 200, kept: 180, latest }; },
    tagBoard: async (workspace) => { taggedWorkspace = workspace; },
    importBoard: async (opts) => { importOpts = opts; return { samples: { imported: 3 } }; }
  });

  assert.equal(collectOpts.root, path.join(libraryDir, 'mj-workspace'), '产物落在库目录下，和手动跑同一个工作区');
  assert.deepEqual([...collectOpts.skipIds], ['known-1'], '已在库的作业不再重复下载');
  assert.equal(taggedWorkspace, collectOpts.root, '打标跑在刚采出来的工作区上');
  assert.equal(importOpts.samplesOnly, true, '巡检只导社区样本，不碰「我的素材」');
  assert.equal(result.imported, 3);
  assert.equal(result.watermark, localIso(new Date(latest)), '水位只用来展示「榜上最新一条」');

  const after = getWatchTarget(db, target.id);
  assert.equal(after.lastStatus, 'ok');
  assert.equal(after.lastImported, 3);
  assert.equal(after.progress, null, '跑完清掉进度');
  assert.ok(after.nextRunAt, '跑完排下一轮');
  db.close();
});

test('榜单巡检：打标挂了只警告、样本照样入库；拿不到榜算被风控', async () => {
  const db = openDb(libraryDir);
  const { target } = addWatchTarget(db, {
    platform: 'midjourney', kind: 'board', sourceId: 'mj-explore',
    name: 'Midjourney 探索榜', collection: 'MJ 社区样本'
  });
  const base = {
    libraryDir,
    collectBoard: async () => ({ fetched: 200, kept: 180, latest: 0 }),
    importBoard: async () => ({ samples: { imported: 2 } })
  };

  const warned = await runWatchTarget(db, target.id, {
    ...base, tagBoard: async () => { throw new Error('LLM 未配置'); }
  });
  assert.equal(warned.imported, 2, '打标失败不影响导入');
  assert.match(warned.stale, /打标失败/);
  assert.equal(getWatchTarget(db, target.id).lastStatus, 'ok', '打标失败不是整轮失败');
  assert.match(getWatchTarget(db, target.id).lastError, /LLM 未配置/);

  const blocked = await runWatchTarget(db, target.id, {
    ...base, collectBoard: async () => { throw new Error('上游接口没有返回任何作业'); }
  });
  assert.equal(blocked.blocked, true);
  assert.equal(getWatchTarget(db, target.id).lastStatus, 'blocked');
  db.close();
});

test('监控统计：榜单按 origin.system 归堆，「有提示词」单独数', () => {
  const dir = path.join(tmp, 'library-board-stats');
  fs.mkdirSync(dir, { recursive: true });
  const db = openDb(dir);
  addBoardSample(db, 's1', '一条提示词');
  addBoardSample(db, 's2');
  const board = addWatchTarget(db, {
    platform: 'midjourney', kind: 'board', sourceId: 'mj-explore',
    name: 'Midjourney 探索榜', collection: 'MJ 社区样本'
  }).target;
  const cell = watchStats(db, [board]).get(board.id);
  assert.deepEqual(cell, { assets: 2, withBody: 0, withPrompt: 1 }, '榜单的样本没有正文，只有提示词非空的才数');
  db.close();
});

test('来源素材：行数与卡片上的「已入库」同一口径，双来源素材两边都能看到', () => {
  const dir = path.join(tmp, 'library-source-ids');
  fs.mkdirSync(dir, { recursive: true });
  const db = openDb(dir);
  const put = (id, origin, extra) => insertAsset(db, {
    id, title: id, type: 'image', collection: '视频转录', tags: [], ext: 'JPG',
    createdAt: '2026-01-01T00:00:00', updatedAt: '2026-01-01T00:00:00', origin, ...extra
  });

  // A1 双来源：既在某 UP 的投稿里，又在一个收藏夹里。
  put('A1', { platform: 'bilibili', id: 'bilibili:BV1', up: { mid: '111', id: 'up:111' }, album: { id: 'fid-1' } });
  put('A2', { platform: 'bilibili', id: 'bilibili:BV2', up: { mid: '111', id: 'up:111' } });
  put('A3', { platform: 'bilibili', id: 'bilibili:BV3', up: { mid: '222', id: 'up:222' } });
  put('A4', { platform: 'bilibili', id: 'bilibili:BV4', up: { mid: '111' } }, { deletedAt: '2026-02-01T00:00:00' });

  const space = addWatchTarget(db, { platform: 'bilibili', kind: 'space', sourceId: '111', collection: '视频转录' }).target;
  const album = addWatchTarget(db, { platform: 'bilibili', kind: 'album', sourceId: 'fid-1', collection: '视频转录' }).target;
  const board = addWatchTarget(db, {
    platform: 'midjourney', kind: 'board', sourceId: 'mj-explore', collection: 'MJ 社区样本'
  }).target;

  const stats = watchStats(db, [space, album, board]);
  for (const target of [space, album, board]) {
    assert.equal(watchSourceIds(db, target).length, stats.get(target.id).assets,
      '列表行数必须等于卡片上的「已入库」，否则点开就穿帮');
  }
  assert.deepEqual(watchSourceIds(db, space).sort(), ['A1', 'A2'], '回收站里的那条不算');
  assert.deepEqual(watchSourceIds(db, album), ['A1'], '双来源素材在两个卡片里都看得到（交集视图，不是归属）');
  assert.deepEqual(watchSourceIds(db, board), []);
  db.close();
});
