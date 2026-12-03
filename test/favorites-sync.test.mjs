// 收藏夹同步的验收：快照契约、收藏夹配置、平台差异（小红书开详情页 / 抖音列表直给）、
// 幂等 upsert、人工字段保护、封面落地、风控停手。全程假快照 + 假详情页 + 假下载器，不联网。
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDb, insertAsset, getAsset, nextId, transaction } from '../server/db.mjs';
import {
  syncAlbum, normalizeSnapshot, loadAlbums, selectAlbums, latestSnapshot, slugOf
} from '../tools/favorites/sync.mjs';
import { resolvePlatform } from '../tools/favorites/platforms/index.mjs';
import { snapshotFromFavorites } from '../tools/favorites/platforms/douyin.mjs';
import { collectAlbum, noteFromMedia, parseSubtitleJson, pickSubtitle, fetchSubtitle } from '../tools/favorites/platforms/bilibili.mjs';

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64'
);
const HERE = path.dirname(fileURLToPath(import.meta.url));
const XHS_FIXTURE = path.join(HERE, 'fixtures', 'favorites-xhs.sample.json');
const DOUYIN_FIXTURE = path.join(HERE, 'fixtures', 'douyin-favorites.sample.json');
const BILI_FIXTURE = path.join(HERE, 'fixtures', 'bili-favlist.sample.json');
const BOARD_ID = '6940b400000000001103e85d';
const BILI_FID = '3745603465';
const XHS_ALBUM = { platform: 'xiaohongshu', name: '教程', source: BOARD_ID, collection: '视频转录', tags: ['小红书'] };
const DY_ALBUM = { platform: 'douyin', name: '教程', source: '教程', collection: '视频转录', tags: ['抖音'] };
const BILI_ALBUM = { platform: 'bilibili', name: '教程', source: BILI_FID, collection: '视频转录', tags: ['B站'] };
const XHS = resolvePlatform('xiaohongshu');
const DOUYIN = resolvePlatform('douyin');
const BILI = resolvePlatform('bilibili');
const TIME = Date.UTC(2026, 10, 20, 2, 0, 0);

let tmp;
let libraryDir;

const detailFor = (note) => ({
  noteId: note.noteId,
  time: TIME,
  title: note.title,
  type: note.isVideo ? 'video' : 'normal',
  desc: '这是「' + note.noteId + '」的简介正文',
  tags: ['教程', 'AI工具'],
  likes: '1200',
  collects: '300'
});

/** 先把库里已有的那条写进去：带一个人工改过的标题，用来验证不被覆盖。 */
function seedExisting() {
  const db = openDb(libraryDir);
  const id = nextId(db);
  transaction(db, () => insertAsset(db, {
    id,
    title: '我手改过的标题',
    type: 'doc',
    collection: '视频转录',
    tags: ['B站'],
    ext: 'LINK',
    dims: '—',
    bytes: 0,
    createdAt: '2026-11-01T00:00:00',
    updatedAt: '2026-11-01T00:00:00',
    author: '',
    uses: 0,
    favorite: false,
    status: 'index-only',
    version: 'v1',
    desc: '',
    source: '',
    credit: '小红书',
    license: '版权归原作者，个人检索用',
    frames: [],
    thumb: 'none',
    body: null,
    origin: { system: 'bili', id: 'xiaohongshu:OLD1', platform: 'xiaohongshu', path: '', files: [], thumbs: [], missing: false },
    importBatch: 'bili-2026-11-26',
    dirty: ['title'],
    deletedAt: null,
    schemaVersion: 1
  }));
  db.close();
  return id;
}

before(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-fav-'));
  libraryDir = path.join(tmp, 'library');
  seedExisting();
});

after(() => { if (tmp) fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); });

/* ---------------- 配置与平台 ---------------- */

test('albums.json：按平台、名字、source 选收藏夹', () => {
  const albums = loadAlbums();
  assert.ok(albums.length >= 4);
  const xhs = albums.find((a) => a.platform === 'xiaohongshu' && a.name === '教程');
  assert.equal(xhs.source, BOARD_ID);
  assert.deepEqual(xhs.tags, ['小红书']);
  assert.ok(albums.some((a) => a.platform === 'douyin' && a.source === '图文'));

  assert.equal(selectAlbums(albums, '教程', 'xiaohongshu').length, 1);
  assert.equal(selectAlbums(albums, BOARD_ID).length, 1);
  assert.equal(selectAlbums(albums, '', '抖音').every((a) => a.platform === 'douyin'), true);
  assert.equal(selectAlbums(albums, '不存在的收藏夹').length, 0);
});

test('平台别名：xhs / 小红书 / dy 都能解析', () => {
  assert.equal(resolvePlatform('xhs').id, 'xiaohongshu');
  assert.equal(resolvePlatform('小红书').id, 'xiaohongshu');
  assert.equal(resolvePlatform('dy').id, 'douyin');
  assert.equal(resolvePlatform('抖音').id, 'douyin');
  assert.equal(resolvePlatform('bilibili').id, 'bilibili');
  assert.equal(resolvePlatform('B站').id, 'bilibili');
  assert.equal(resolvePlatform('微博'), null);
});

test('快照文件名只压掉危险字符，中文保留', () => {
  assert.equal(slugOf('教程'), '教程');
  assert.equal(slugOf('AI/工具 与*剪辑'), 'AI-工具-与-剪辑');
  assert.equal(slugOf('///'), 'album');
});

test('快照定位：按平台前缀 + 收藏夹名，小红书兼容旧的日期命名', () => {
  const dir = path.join(tmp, 'reports');
  fs.mkdirSync(dir, { recursive: true });
  assert.equal(latestSnapshot(XHS_ALBUM, dir), '');
  fs.writeFileSync(path.join(dir, 'xhs-board-2026-11-30.json'), '{}');
  assert.match(latestSnapshot(XHS_ALBUM, dir), /xhs-board-2026-11-30\.json$/, '旧命名要能用，免得为改名重采');
  fs.writeFileSync(path.join(dir, 'xhs-board-教程-2026-11-30.json'), '{}');
  assert.match(latestSnapshot(XHS_ALBUM, dir), /xhs-board-教程-2026-11-30\.json$/);
  fs.writeFileSync(path.join(dir, 'douyin-fav-教程-2026-11-30.json'), '{}');
  assert.match(latestSnapshot(DY_ALBUM, dir), /douyin-fav-教程-2026-11-30\.json$/, '抖音不认「xhs-board-日期」那种旧名');
});

test('快照 key 兼容 camelCase 与 snake_case', () => {
  const { board, notes } = normalizeSnapshot({
    board: { id: 'b1', name: '教程', note_count: 7 },
    notes: [{ noteId: 'n1', xsecToken: 't', isVideo: true, publishedAt: '2026-01-01T00:00:00', desc: '正文' }]
  });
  assert.equal(board.title, '教程');
  assert.equal(board.noteCount, 7);
  assert.equal(notes[0].noteId, 'n1');
  assert.equal(notes[0].token, 't');
  assert.equal(notes[0].isVideo, true);
  assert.equal(notes[0].body, '正文', '列表里带的简介要能进正文');
});

test('抖音适配：把收藏产物转成快照契约（标题取首行、简介进正文、图文/视频）', () => {
  const snapshot = snapshotFromFavorites(DOUYIN_FIXTURE, '教程');
  assert.equal(snapshot.board.title, '教程');
  assert.equal(snapshot.notes.length, 2);
  const video = snapshot.notes[0];
  assert.equal(video.note_id, '7712429672119198601');
  assert.equal(video.title, 'AI提示词“荷兰角” #电影感 #创意拍摄', '标题取 desc 首行');
  assert.match(video.body, /第二行说明怎么复用/, '正文是 desc 全文');
  assert.equal(video.is_video, true);
  assert.equal(video.likes, '6443');
  assert.match(video.published_at, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/);
  const image = snapshot.notes[1];
  assert.equal(image.is_video, false, 'is_image 的要标成图文');
  assert.equal(snapshotFromFavorites(DOUYIN_FIXTURE, '不存在的收藏夹'), null);
});

/* ---------------- 小红书：要开详情页 ---------------- */

test('小红书：新笔记入库（正文来自详情页），没有 token 的不开页', async () => {
  const report = await syncAlbum({
    snapshotPath: XHS_FIXTURE, libraryDir, album: XHS_ALBUM, platform: XHS,
    fetchDetail: async (n) => detailFor(n), downloader: async () => PNG
  });
  assert.equal(report.platform, 'xiaohongshu');
  assert.equal(report.imported, 2);
  assert.equal(report.updated, 1, '库里已有的那条要被更新');
  assert.equal(report.detailFetched, 2);
  assert.equal(report.detailSkippedNoToken, 1);

  const db = openDb(libraryDir);
  const row = getAsset(db, db.prepare("SELECT id FROM assets WHERE origin LIKE '%xiaohongshu:NEW1%'").get().id);
  assert.equal(row.collection, '视频转录');
  assert.equal(row.status, 'ready');
  assert.equal(row.ext, 'MD');
  assert.match(row.body, /NEW1」的简介正文/);
  assert.equal(row.publishedAt, '2026-11-20T10:00:00');
  assert.match(row.desc, /小红书 · 图文/);
  assert.ok(row.tags.includes('小红书') && row.tags.includes('教程'));
  assert.match(row.source, /xsec_token=tok-new1/);
  assert.equal(row.origin.system, 'xhs-board');
  assert.equal(row.origin.album.title, '教程');
  assert.equal(row.origin.boardUrl, 'https://www.xiaohongshu.com/board/' + BOARD_ID + '/NEW1');
  assert.equal(row.thumb, 'ready');
  assert.match(row.origin.path, /items[\\/]AW-\d+$/);
  assert.ok(fs.existsSync(path.join(row.origin.path, 'NEW1.png')), '封面落进这条素材自己的目录');
  db.close();
});

test('小红书：人工改过的标题不被覆盖，空字段被补上', () => {
  const db = openDb(libraryDir);
  const row = getAsset(db, db.prepare("SELECT id FROM assets WHERE origin LIKE '%xiaohongshu:OLD1%'").get().id);
  db.close();
  assert.equal(row.title, '我手改过的标题');
  assert.match(row.body, /OLD1」的简介正文/);
  assert.equal(row.author, '某作者');
});

test('小红书：重跑零写入，未变的笔记不动 updatedAt', async () => {
  const db = openDb(libraryDir);
  const before = db.prepare('SELECT id, updatedAt, title FROM assets ORDER BY id').all();
  db.close();
  const report = await syncAlbum({
    snapshotPath: XHS_FIXTURE, libraryDir, album: XHS_ALBUM, platform: XHS,
    fetchDetail: async (n) => detailFor(n), downloader: async () => PNG
  });
  assert.equal(report.imported + report.updated, 0);
  assert.equal(report.unchanged, 3);
  const db2 = openDb(libraryDir);
  const after = db2.prepare('SELECT id, updatedAt, title FROM assets ORDER BY id').all();
  db2.close();
  assert.deepEqual(after, before);
});

/* ---------------- 抖音：列表直给，不开页 ---------------- */

test('抖音：整包入库，正文直接来自列表，一次详情页都不开', async () => {
  const lib = path.join(tmp, 'library-douyin');
  const snapshot = snapshotFromFavorites(DOUYIN_FIXTURE, '教程');
  const snapshotPath = path.join(tmp, 'douyin-fav-教程-2026-11-30.json');
  fs.writeFileSync(snapshotPath, JSON.stringify(snapshot));
  let detailCalls = 0;
  const report = await syncAlbum({
    snapshotPath, libraryDir: lib, album: DY_ALBUM, platform: DOUYIN,
    fetchDetail: async () => { detailCalls += 1; return {}; },
    downloader: async () => PNG
  });
  assert.equal(report.imported, 2);
  assert.equal(detailCalls, 0, '列表里有简介就不该开详情页');
  assert.equal(report.detailFetched, 0);

  const db = openDb(lib);
  const row = getAsset(db, db.prepare("SELECT id FROM assets WHERE origin LIKE '%douyin:7712429672119198601%'").get().id);
  assert.match(row.body, /第二行说明怎么复用/, '简介进正文');
  assert.match(row.source, /^https:\/\/www\.douyin\.com\/video\/7712429672119198601$/);
  assert.match(row.desc, /抖音 · 视频/);
  assert.equal(row.status, 'ready');
  assert.equal(row.origin.system, 'douyin-fav');
  assert.equal(row.origin.platform, 'douyin');
  assert.equal(row.origin.token, undefined, '抖音没有 token 字段就别塞空值');
  assert.ok(row.tags.includes('抖音'));
  assert.match(row.origin.path, /items[\\/]AW-\d+$/);
  assert.ok(fs.existsSync(path.join(row.origin.path, '7712429672119198601.png')));

  const image = getAsset(db, db.prepare("SELECT id FROM assets WHERE origin LIKE '%douyin:7709851183268350309%'").get().id);
  assert.match(image.source, /\/note\/7709851183268350309$/, '图文的链接形状不同');
  assert.match(image.desc, /抖音 · 图文/);
  db.close();
});

/* ---------------- 共同不变量 ---------------- */

test('库里挂着收藏夹但快照里没了 → 只报告，不删不动', async () => {
  const db = openDb(libraryDir);
  const id = nextId(db);
  transaction(db, () => insertAsset(db, {
    id, title: '被移出专辑的旧笔记', type: 'doc', collection: '视频转录', tags: [], ext: 'LINK', dims: '—',
    bytes: 0, createdAt: '2026-11-02T00:00:00', updatedAt: '2026-11-02T00:00:00', author: '', uses: 0,
    favorite: false, status: 'index-only', version: 'v1', desc: '', source: '', credit: '', license: '',
    frames: [], thumb: 'none', body: null,
    origin: { system: 'xhs-board', id: 'xiaohongshu:GONE1', platform: 'xiaohongshu', album: { id: BOARD_ID, title: '教程', noteCount: 4 }, path: '', files: [], thumbs: [], missing: false },
    importBatch: 'xhs-board-教程-2026-11-01', dirty: [], deletedAt: null, schemaVersion: 1
  }));
  db.close();

  const report = await syncAlbum({ snapshotPath: XHS_FIXTURE, libraryDir, album: XHS_ALBUM, platform: XHS, details: false, download: false });
  assert.equal(report.missingFromSnapshot.length, 1);
  assert.equal(report.missingFromSnapshot[0].originId, 'xiaohongshu:GONE1');

  const db2 = openDb(libraryDir);
  assert.ok(getAsset(db2, id), '只报告，不许删');
  assert.equal(report.countCheck.notInAlbum, 1);
  db2.close();
});

test('--backfill：补历史字段但不改 updatedAt；不加它时才刷', async () => {
  const lib = path.join(tmp, 'library-backfill');
  const snapshotPath = path.join(tmp, 'douyin-fav-教程-2026-11-30.json');
  const snapshot = snapshotFromFavorites(DOUYIN_FIXTURE, '教程');
  fs.writeFileSync(snapshotPath, JSON.stringify(snapshot));

  // 先入库一份「只有元数据、没有正文」的模拟：把正文清掉、更新时间定在过去。
  await syncAlbum({ snapshotPath, libraryDir: lib, album: DY_ALBUM, platform: DOUYIN, downloader: async () => PNG });
  const db = openDb(lib);
  const row = db.prepare("SELECT id FROM assets WHERE origin LIKE '%douyin:7712429672119198601%'").get();
  db.prepare("UPDATE assets SET body = NULL, updatedAt = '2026-11-01T00:00:00', status = 'index-only' WHERE id = ?").run(row.id);
  db.close();

  const backfilled = await syncAlbum({
    snapshotPath, libraryDir: lib, album: DY_ALBUM, platform: DOUYIN, backfill: true, downloader: async () => PNG
  });
  assert.equal(backfilled.updated, 1, '只补被清空的那一条');
  let db2 = openDb(lib);
  let after = getAsset(db2, row.id);
  assert.match(after.body, /第二行说明怎么复用/, '正文补上了');
  assert.equal(after.updatedAt, '2026-11-01T00:00:00', '补历史字段不许动 updatedAt');
  db2.close();

  // 再清一次，这次不加 --backfill：同样补正文，但 updatedAt 要更新。
  db2 = openDb(lib);
  db2.prepare("UPDATE assets SET body = NULL, updatedAt = '2026-11-01T00:00:00', status = 'index-only' WHERE id = ?").run(row.id);
  db2.close();
  const normal = await syncAlbum({
    snapshotPath, libraryDir: lib, album: DY_ALBUM, platform: DOUYIN, downloader: async () => PNG, now: new Date('2026-11-30T21:00:00')
  });
  assert.ok(normal.updated >= 1);
  db2 = openDb(lib);
  after = getAsset(db2, row.id);
  db2.close();
  assert.equal(after.updatedAt, '2026-11-30T21:00:00', '日常增量要留痕');
});

test('B站适配：收藏接口响应 → 快照契约（失效条目丢掉、简介进正文、收藏数进 desc）', async () => {
  const page = JSON.parse(fs.readFileSync(BILI_FIXTURE, 'utf8'));
  assert.equal(noteFromMedia(page.medias[1]), null, 'attr≠0 的失效条目要丢');
  const first = noteFromMedia(page.medias[0]);
  assert.equal(first.note_id, 'BV1aaaaaaaa1');
  assert.equal(first.author, '某UP');
  assert.match(first.body, /装配约束的三种写法/, 'intro 就是简介');
  assert.equal(first.likes, '320');
  assert.equal(first.collects, '950');
  assert.match(first.published_at, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/);

  const snapshot = await collectAlbum(BILI_ALBUM, { fetchPage: async () => page });
  assert.equal(snapshot.board.title, '教程');
  assert.equal(snapshot.notes.length, 2, '失效的那条不进快照');
  assert.equal(snapshot.board.noteCount, 3, '标注数照平台给的原样保留');
});

test('B站采集：按 has_more 翻页并去重', async () => {
  const page1 = { info: { title: '教程', media_count: 3 }, has_more: true, medias: [{ bvid: 'BV1x', title: 'a', upper: { name: 'u' }, attr: 0 }, { bvid: 'BV1y', title: 'b', upper: { name: 'u' }, attr: 0 }] };
  const page2 = { info: { title: '教程', media_count: 3 }, has_more: false, medias: [{ bvid: 'BV1y', title: 'b', upper: { name: 'u' }, attr: 0 }, { bvid: 'BV1z', title: 'c', upper: { name: 'u' }, attr: 0 }] };
  const pages = [page1, page2];
  const asked = [];
  const snapshot = await collectAlbum(BILI_ALBUM, {
    fetchPage: async (fid, pn) => { asked.push([fid, pn]); return pages[pn - 1]; }
  });
  assert.deepEqual(asked, [[BILI_FID, 1], [BILI_FID, 2]]);
  assert.deepEqual(snapshot.notes.map((n) => n.note_id), ['BV1x', 'BV1y', 'BV1z'], '跨页重复要按 bvid 去重');
  assert.equal(snapshot.board.hasMore, false);
});

test('B站：整包入库，正文直接来自列表，不开详情页', async () => {
  const lib = path.join(tmp, 'library-bili');
  const snapshot = await collectAlbum(BILI_ALBUM, { fetchPage: async () => JSON.parse(fs.readFileSync(BILI_FIXTURE, 'utf8')) });
  const snapshotPath = path.join(tmp, 'bili-fav-教程-2026-11-30.json');
  fs.writeFileSync(snapshotPath, JSON.stringify(snapshot));
  let detailCalls = 0;
  const report = await syncAlbum({
    snapshotPath, libraryDir: lib, album: BILI_ALBUM, platform: BILI,
    downloader: async () => PNG
  });
  assert.equal(report.imported, 2);
  assert.equal(report.detailFetched, 0, 'B站 的详情抓取器是 null，这条路径压根不存在');
  assert.equal(detailCalls, 0);

  const db = openDb(lib);
  const row = getAsset(db, db.prepare("SELECT id FROM assets WHERE origin LIKE '%bilibili:BV1aaaaaaaa1%'").get().id);
  assert.equal(row.source, 'https://www.bilibili.com/video/BV1aaaaaaaa1');
  assert.match(row.body, /装配约束的三种写法/);
  assert.match(row.desc, /B站 · 视频 · 赞320/);
  assert.equal(row.origin.system, 'bili-fav');
  assert.ok(row.tags.includes('B站'));
  assert.match(row.origin.path, /items[\\/]AW-\d+$/);
  assert.ok(fs.existsSync(path.join(row.origin.path, 'BV1aaaaaaaa1.png')));
  db.close();
});

test('连续被风控 4 次就停手，已写的不回滚', async () => {
  const lib = path.join(tmp, 'library-blocked');
  const blockedSnapshot = path.join(tmp, 'blocked.json');
  fs.writeFileSync(blockedSnapshot, JSON.stringify({
    board: { id: BOARD_ID, title: '教程', noteCount: 6 },
    notes: Array.from({ length: 6 }, (_, i) => ({ note_id: 'B' + i, xsec_token: 'tok' + i, title: '风控样例' + i }))
  }));
  const report = await syncAlbum({
    snapshotPath: blockedSnapshot, libraryDir: lib, album: XHS_ALBUM, platform: XHS, gap: 0,
    fetchDetail: async () => { throw new Error('blocked /404/sec_abc'); },
    downloader: async () => PNG
  });
  assert.equal(report.stoppedByRateLimit, true);
  assert.equal(report.detailFailed.length, 4, '撞到第 4 次就停');
  assert.ok(report.imported >= 1, '停手前写进去的保留');
});

test('dry-run 不建表不写行', async () => {
  const lib = path.join(tmp, 'library-dry');
  const report = await syncAlbum({
    snapshotPath: XHS_FIXTURE, libraryDir: lib, album: XHS_ALBUM, platform: XHS, dryRun: true,
    fetchDetail: async (n) => detailFor(n), downloader: async () => PNG
  });
  assert.equal(report.dryRun, true);
  assert.equal(report.imported, 3);
  assert.equal(fs.existsSync(path.join(lib, 'items')), false, 'dry-run 不建素材目录');
  const db = openDb(lib);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM assets').get().c, 0);
  db.close();
});

/* ---------------- B站 AI 字幕 ---------------- */

const SUB_JSON = { body: [{ from: 0, to: 2.4, content: '第一句。' }, { from: 2.4, to: 5, content: '第二句。' }, { from: 5, to: 6, content: '   ' }] };

test('字幕 JSON → 纯文本；多条字幕优先挑 AI 中文', () => {
  assert.equal(parseSubtitleJson(SUB_JSON), '第一句。\n第二句。');
  const picked = pickSubtitle([
    { lan: 'en-US', subtitle_url: '//x/en.json' },
    { lan: 'ai-zh', subtitle_url: '//x/ai.json', ai_type: 1 },
    { lan: 'zh-CN', subtitle_url: '//x/zh.json' }
  ]);
  assert.equal(picked.lan, 'ai-zh');
  assert.equal(pickSubtitle([]), null);
  assert.equal(pickSubtitle([{ lan: 'zh-CN' }]), null, '没有 subtitle_url 的不算');
});

test('字幕抓取：view→cid→wbi 签名的 player→字幕 JSON 走通；匿名时告知要登录', async () => {
  const NAV = { code: 0, data: { wbi_img: { img_url: 'https://x/7cd084941338484aae1ad9425b84077c.png', sub_url: 'https://x/4932caff0ff746eab6f01bf08b70ac45.png' } } };
  const calls = [];
  const fakeJson = async (url) => {
    calls.push(url);
    if (url.includes('/x/web-interface/view')) return { code: 0, data: { cid: 123 } };
    if (url.includes('/x/web-interface/nav')) return NAV;
    if (url.includes('/x/player/wbi/v2')) return { code: 0, data: { subtitle: { subtitles: [{ lan: 'ai-zh', subtitle_url: '//aisub.example.com/a.json' }] } } };
    return SUB_JSON;
  };
  const got = await fetchSubtitle('BV1aaaaaaaa1', { cookieHeader: 'SESSDATA=xx', json: fakeJson });
  assert.equal(got.state, 'ok');
  assert.match(got.text, /第一句/);
  assert.equal(got.lan, 'ai-zh');
  assert.equal(calls.length, 4, 'view → nav → 签名 player → 字幕 JSON');
  const playerCall = calls.find((u) => u.includes('/x/player/wbi/v2'));
  assert.ok(playerCall, '必须走签名接口：未签名的 player/v2 会串片');
  assert.match(playerCall, /[?&]w_rid=/);
  assert.match(calls[calls.length - 1], /^https:\/\/aisub\.example\.com/, '协议相对的地址要补 https');

  const anon = await fetchSubtitle('BV1aaaaaaaa1', {
    json: async (url) => {
      if (url.includes('/x/player/wbi/v2')) return { code: 0, data: { subtitle: { subtitles: [] } } };
      if (url.includes('/x/web-interface/nav')) return NAV;
      return { code: 0, data: { cid: 123 } };
    }
  });
  assert.equal(anon.state, 'login-required', '没有 cookie 且没字幕 → 提示要登录');
});

test('字幕只补空正文：有正文的一条请求都不发', async () => {
  const lib = path.join(tmp, 'library-subtitle');
  const snapshotPath = path.join(tmp, 'bili-sub-2026-11-30.json');
  const snapshot = {
    board: { id: BILI_FID, title: '教程', noteCount: 2 },
    notes: [
      { note_id: 'BV1sub0000001', title: '已经有摘要的视频', author: 'UP甲', is_video: true, published_at: '2026-01-01T00:00:00', body: '' },
      { note_id: 'BV1sub0000002', title: '没有正文的视频', author: 'UP乙', is_video: true, published_at: '2026-01-02T00:00:00', body: '' }
    ]
  };
  fs.writeFileSync(snapshotPath, JSON.stringify(snapshot));
  await syncAlbum({ snapshotPath, libraryDir: lib, album: BILI_ALBUM, platform: BILI, downloader: async () => PNG });

  const db = openDb(lib);
  const rows = db.prepare("SELECT id, origin FROM assets WHERE origin LIKE '%bilibili:BV1sub%'").all();
  const firstId = rows.find((r) => String(r.origin).includes('BV1sub0000001')).id;
  const secondId = rows.find((r) => String(r.origin).includes('BV1sub0000002')).id;
  db.prepare("UPDATE assets SET body = ?, status = 'ready' WHERE id = ?").run('## 概述\n这是老数据的 AI 摘要', firstId);
  db.close();

  let calls = 0;
  const report = await syncAlbum({
    snapshotPath, libraryDir: lib, album: BILI_ALBUM, platform: BILI, subtitles: true, subtitleGap: 0,
    fetchSubtitle: async (note) => { calls += 1; return { state: 'ok', text: '字幕原文：' + note.noteId, lan: 'ai-zh' }; },
    downloader: async () => PNG
  });
  assert.equal(calls, 1, '有正文的那条不去发请求');
  assert.equal(report.subtitleFetched, 1);
  assert.equal(report.subtitleSkipped, 1);

  let db2 = openDb(lib);
  const first = getAsset(db2, firstId);
  assert.equal(first.body, '## 概述\n这是老数据的 AI 摘要', '有正文的素材绝不被字幕顶掉');
  assert.equal(first.origin.subtitle, undefined, '也不留字幕标记');
  const second = getAsset(db2, secondId);
  assert.equal(second.body, '字幕原文：BV1sub0000002', '空的才用字幕填');
  assert.equal(second.origin.subtitle.state, 'ok');
  db2.close();

  // 重跑：两条都有正文了，一次请求都不该再发。
  const again = await syncAlbum({
    snapshotPath, libraryDir: lib, album: BILI_ALBUM, platform: BILI, subtitles: true, subtitleGap: 0,
    fetchSubtitle: async (note) => { calls += 1; return { state: 'ok', text: '不该再取', lan: 'ai-zh' }; },
    downloader: async () => PNG
  });
  assert.equal(calls, 1, '重跑不再抓任何字幕');
  assert.equal(again.subtitleSkipped, 2);
});

test('标题截断不切断 emoji：重跑不再反复重写同一条', async () => {
  const lib = path.join(tmp, 'library-emoji');
  const snapshotPath = path.join(tmp, 'douyin-emoji-2026-11-30.json');
  // 39 个字符 + 一个 emoji（两个 UTF-16 码元）→ 截到 40 会把它劈成半个
  const title = 'a'.repeat(39) + '😀' + '后面还有很长一串说明文字';
  fs.writeFileSync(snapshotPath, JSON.stringify({
    board: { id: '教程', title: '教程', noteCount: 1 },
    notes: [{ note_id: 'EMOJI1', title, author: '某UP', is_video: false, published_at: '2026-01-01T00:00:00', body: '正文' }]
  }));

  await syncAlbum({ snapshotPath, libraryDir: lib, album: DY_ALBUM, platform: DOUYIN, downloader: async () => PNG });
  const db = openDb(lib);
  const row = getAsset(db, db.prepare("SELECT id FROM assets WHERE origin LIKE '%douyin:EMOJI1%'").get().id);
  db.close();
  assert.ok(!/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/.test(row.title), '标题里不许有孤立代理项');
  assert.ok(row.title.endsWith('…'));

  const again = await syncAlbum({ snapshotPath, libraryDir: lib, album: DY_ALBUM, platform: DOUYIN, downloader: async () => PNG });
  assert.equal(again.updated, 0, '同一条不该每次重跑都重写');
  assert.equal(again.unchanged, 1);
});

test('对账报告按平台+收藏夹命名、带时间戳，同日重跑不互相覆盖', async () => {
  const reportDir = path.join(tmp, 'reports-out');
  const lib = path.join(tmp, 'lib-report');
  const first = await syncAlbum({
    snapshotPath: XHS_FIXTURE, libraryDir: lib, album: XHS_ALBUM, platform: XHS, details: false, download: false,
    reportDir, now: new Date('2026-11-30T18:00:00')
  });
  const second = await syncAlbum({
    snapshotPath: XHS_FIXTURE, libraryDir: lib, album: XHS_ALBUM, platform: XHS, details: false, download: false,
    reportDir, now: new Date('2026-11-30T19:30:00')
  });
  assert.match(first.reportFile, /fav-sync-xiaohongshu-教程-2026-11-30T180000\.json$/);
  assert.notEqual(first.reportFile, second.reportFile);
  assert.ok(fs.existsSync(first.reportFile) && fs.existsSync(second.reportFile));
});
