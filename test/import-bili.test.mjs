// 视频转录导入的验收：CSV 全集 + 产物补正文 + 本地封面优先/缺的下载 + 索引条目状态 + 幂等。
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDb, writeAsset } from '../server/db.mjs';
import { importBili, parseCsv } from '../tools/import-bili.mjs';

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64'
);

let tmp;
let srcRoot;
let libraryDir;
let downloadCalls = 0;
let failDownload = true;

const downloader = async (url) => {
  downloadCalls += 1;
  if (url.includes('fail')) throw new Error('HTTP 403');
  return PNG;
};

before(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-bili-'));
  srcRoot = path.join(tmp, 'bili');
  libraryDir = path.join(tmp, 'library');
  fs.mkdirSync(path.join(srcRoot, '10_raw', '01_B站视频转录'), { recursive: true });
  fs.mkdirSync(path.join(srcRoot, '10_raw', '02_抖音视频转录'), { recursive: true });
  fs.mkdirSync(path.join(srcRoot, '.scratch', 'bili_covers'), { recursive: true });

  const csv = [
    '标题,视频ID,平台,任务状态,UP主,来源链接,摘要,封面链接,wiki摘要,上传时间,下载时间,最近发现',
    '带逗号的标题，第二个逗号,BV1AAAA,bilibili,success,某UP,https://www.bilibili.com/video/BV1AAAA,这不是摘要，是真正的摘要,https://i0.hdslb.com/a.jpg,https://doc/x,2023-04-28,,1',
    '抖音样例,7407258775695920395,douyin,success,抖UP,https://v.douyin.com/x/,抖音摘要,https://p3.douyinpic.com/b.jpg,,2024-01-02,,2',
    '小红书样例,69410579000000001e034e22,xiaohongshu,failed,书UP,https://www.xiaohongshu.com/x,书摘要,https://fail.example.com/c.jpg,,2024-02-03,,3'
  ].join('\n');
  fs.writeFileSync(path.join(srcRoot, '媒体库-导入-3412行.csv'), csv);

  fs.writeFileSync(path.join(srcRoot, '10_raw', '01_B站视频转录', 'BV1AAAA.md'), [
    '---',
    'title: BV1AAAA.txt - Summary',
    '内容域:',
    '  - 网文写作',
    '子主题:',
    '  - 爽点与节奏',
    '资料形态:',
    '  - 案例拆解',
    '---',
    '',
    '## 概述',
    '',
    '本文讲读者视角自审。'
  ].join('\n'));

  fs.writeFileSync(path.join(srcRoot, '10_raw', '02_抖音视频转录', '7407258775695920395.txt'),
    '转录文件：x.wav\n转录时间：2026-04-08\n==================================================\n\n[0.00s -> 3.08s] 这期视频是年度最佳软件盘点\n');

  fs.writeFileSync(path.join(srcRoot, '.scratch', 'bili_covers', '0001.img'), PNG);
  fs.writeFileSync(path.join(srcRoot, '.scratch', 'bili_covers', 'manifest.json'),
    JSON.stringify([{ idx: 1, bvid: 'BV1AAAA', title: 't', raw: '.scratch\\bili_covers\\0001.img' }]));
});

after(() => { if (tmp) fs.rmSync(tmp, { recursive: true, force: true }); });

test('CSV 解析支持字段内逗号与引号', () => {
  const rows = parseCsv('a,b\n"x,y","he said ""hi"""\n');
  assert.deepEqual(rows[0], ['a', 'b']);
  assert.deepEqual(rows[1], ['x,y', 'he said "hi"']);
});

test('产物补正文、本地封面优先、缺的下载、失败留占位', async () => {
  const report = await importBili({ srcRoot, libraryDir, downloader });
  assert.equal(report.rows, 3);
  assert.equal(report.imported, 3);
  assert.equal(report.withBody, 2, 'B站摘要 + 抖音转录');
  assert.equal(report.indexOnly, 1, '小红书没有产物');
  assert.equal(report.coverLocal, 1);
  assert.equal(report.coverDownloaded, 1, '抖音封面走下载');
  assert.equal(report.coverFailed.length, 1, '小红书封面下载失败要记账');
  assert.equal(report.coverMissing, 1);

  const db = openDb(libraryDir);
  const bili = db.prepare("SELECT * FROM assets WHERE origin LIKE '%bilibili:BV1AAAA%'").get();
  const tags = JSON.parse(bili.tags);
  assert.equal(bili.collection, '视频转录');
  assert.equal(bili.status, 'ready');
  assert.equal(bili.ext, 'MD');
  assert.match(bili.body, /读者视角自审/);
  assert.match(bili.title, /带逗号的标题/);
  assert.equal(bili.author, '某UP');
  assert.equal(bili.publishedAt, '2023-04-28T00:00:00', 'CSV 的上传时间要落到发布时间');
  assert.equal(bili.createdAt, '2023-04-28T00:00:00');
  assert.equal(bili.source, 'https://www.bilibili.com/video/BV1AAAA');
  assert.ok(tags.includes('B站') && tags.includes('网文写作') && tags.includes('案例拆解'));

  const origin = JSON.parse(bili.origin);
  assert.match(origin.path, /^items\/AW-\d{4}$/, 'origin.path 指向这条素材自己的目录（相对库目录）');
  assert.ok(fs.existsSync(path.join(libraryDir, origin.path, origin.files[0])), '封面要落进它自己的素材目录');
  assert.ok(fs.existsSync(path.join(libraryDir, origin.path, 'body.md')), '正文是素材目录里的一个文件');
  assert.ok(fs.existsSync(path.join(libraryDir, origin.path, 'desc.md')), '描述单独成文件');
  assert.equal(fs.existsSync(path.join(libraryDir, 'gallery', 'bili')), false, '不再往 gallery/ 里堆');

  const douyin = db.prepare("SELECT * FROM assets WHERE origin LIKE '%douyin:%'").get();
  assert.equal(douyin.status, 'ready');
  assert.equal(douyin.ext, 'TXT');
  assert.match(douyin.body, /年度最佳软件盘点/);

  const xhs = db.prepare("SELECT * FROM assets WHERE origin LIKE '%xiaohongshu:%'").get();
  assert.equal(xhs.status, 'index-only', '没有正文的目录条目要标成仅索引');
  assert.equal(JSON.parse(xhs.frames).length, 0);
  assert.equal(xhs.thumb, 'none');
  db.close();
});

test('重复导入幂等；dry-run 不写库', async () => {
  const again = await importBili({ srcRoot, libraryDir, downloader });
  assert.equal(again.imported, 0);
  assert.equal(again.skippedDup, 3);
  assert.equal(again.publishedBackfill, 0, '已有发布时间的不用补');

  const dryLib = path.join(tmp, 'library-dry');
  const dry = await importBili({ srcRoot, libraryDir: dryLib, dryRun: true, downloader });
  assert.equal(dry.imported, 3);
  assert.equal(fs.existsSync(path.join(dryLib, 'items')), false, 'dry-run 不写素材目录');
  const db = openDb(dryLib);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM assets').get().c, 0);
  db.close();
});

test('--no-download 时不在本地目录的封面直接记缺', async () => {
  const lib2 = path.join(tmp, 'library-nodl');
  const before = downloadCalls;
  const report = await importBili({ srcRoot, libraryDir: lib2, noDownload: true, downloader });
  assert.equal(downloadCalls, before, '关掉下载后不应再联网');
  assert.equal(report.coverLocal, 1);
  assert.equal(report.coverMissing, 2);
});

test('回填：老记录只补发布时间，其它字段不动', async () => {
  const lib3 = path.join(tmp, 'library-backfill');
  await importBili({ srcRoot, libraryDir: lib3, downloader });

  // 模拟「这列是后来才加的」：清掉一条的发布时间。
  const db = openDb(lib3);
  const row = db.prepare("SELECT * FROM assets WHERE origin LIKE '%bilibili:BV1AAAA%'").get();
  writeAsset(db, row.id, { publishedAt: null });
  const beforeRun = db.prepare('SELECT * FROM assets WHERE id = ?').get(row.id);
  db.close();

  const again = await importBili({ srcRoot, libraryDir: lib3, noDownload: true, downloader });
  assert.equal(again.imported, 0);
  assert.ok(again.publishedBackfill >= 1, '缺发布时间的要补');

  const db2 = openDb(lib3);
  const after = db2.prepare('SELECT * FROM assets WHERE id = ?').get(row.id);
  db2.close();
  assert.equal(after.publishedAt, '2023-04-28T00:00:00');
  // 只动了这一列：更新时间、标题、正文都没变
  assert.equal(after.updatedAt, beforeRun.updatedAt);
  assert.equal(after.title, beforeRun.title);
  assert.equal(after.body, beforeRun.body);
});
