// 重建索引：删掉 atlas.sqlite 后，仅凭 items/ 与库根 metadata.json 就能把索引恢复成原样（ADR 0028）。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { openDb, getAsset, collectionSummary, metaGet } from '../server/db.mjs';
import {
  ensureLayout, stage, commit, writeMeta, writeTexts, moveToTrash, stageDirPath,
  readLibraryMeta, libraryMetaPath, itemDir, META_FILE
} from '../server/assetdir.mjs';

const REPO = path.resolve(import.meta.dirname, '..');
const reindex = (lib) => JSON.parse(execFileSync(process.execPath, ['tools/reindex.mjs'], {
  cwd: REPO, env: { ...process.env, LIB_DIR: lib }, encoding: 'utf8'
}));

function makeItem(lib, id, meta, texts = {}) {
  const dir = stage(lib, id);
  fs.writeFileSync(path.join(dir, meta.file || 'pic.png'), 'bytes-' + id);
  fs.writeFileSync(path.join(dir, META_FILE), JSON.stringify({ id, ...meta.meta }));
  commit(lib, id);
  if (Object.keys(texts).length) writeTexts(lib, id, texts);
  return itemDir(lib, id);
}

test('只凭磁盘重建索引：素材、正文、集合、编号、回收站都回得来', () => {
  const lib = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-reindex-'));
  ensureLayout(lib);
  makeItem(lib, 'AW-0001', { meta: { title: '第一条', collection: '视频转录', tags: ['舞蹈'], width: 1200, height: 800, source: 'https://example.com/1', mood: '手加的字段' } }, { body: '# 转录稿\n第一句', prompt: '一只猫' });
  makeItem(lib, 'AW-0002', { meta: { title: '第二条', rating: 4, favorite: true, publishedAt: '2026-01-02T03:04:05' } });
  makeItem(lib, 'AW-0003', { file: 'clip.mp4', meta: { title: '要删的' } });
  moveToTrash(lib, 'AW-0003');
  fs.writeFileSync(libraryMetaPath(lib), JSON.stringify({
    schemaVersion: 1, lastId: 3, collections: [{ name: '视频转录', sort: 10 }]
  }));

  const first = reindex(lib);
  assert.equal(first.scanned, 3, '两条在库 + 一条在回收站');
  assert.equal(first.added, 3);
  fs.rmSync(path.join(lib, 'atlas.sqlite'), { force: true });
  fs.rmSync(path.join(lib, 'atlas.sqlite-wal'), { force: true });
  fs.rmSync(path.join(lib, 'atlas.sqlite-shm'), { force: true });
  const second = reindex(lib);
  assert.equal(second.added, 3, '索引删掉之后要能整库重建');

  const db = openDb(lib);
  const one = getAsset(db, 'AW-0001');
  assert.equal(one.title, '第一条');
  assert.equal(one.collection, '视频转录');
  assert.deepEqual(one.tags, ['舞蹈']);
  assert.equal(one.dims, '1200 × 800');
  assert.equal(one.body, '# 转录稿\n第一句', '正文要从 body.md 读回来');
  assert.equal(one.prompt, '一只猫');
  assert.equal(one.source, 'https://example.com/1');
  assert.equal(one.bytes, 'bytes-AW-0001'.length);
  assert.equal(one.origin.path, path.join(lib, 'items', 'AW-0001'), 'origin.path 指向素材目录');

  const two = getAsset(db, 'AW-0002');
  assert.equal(two.type, 'image');
  assert.equal(two.rating, 4);
  assert.equal(two.favorite, true);
  assert.equal(two.publishedAt, '2026-01-02T03:04:05');

  const three = getAsset(db, 'AW-0003');
  assert.ok(three.deletedAt, '回收站里的素材要标成已删除');

  assert.deepEqual(collectionSummary(db).map((c) => c.name), ['视频转录']);
  assert.equal(metaGet(db, 'schemaVersion'), '1');
  db.close();

  // 手加的字段必须还在文件里（重建不擦未知键）
  const meta = JSON.parse(fs.readFileSync(path.join(itemDir(lib, 'AW-0001'), META_FILE), 'utf8'));
  assert.equal(meta.mood, '手加的字段');
  assert.equal(readLibraryMeta(lib).lastId, 3, '编号按磁盘最大值自愈');
  fs.rmSync(lib, { recursive: true, force: true });
});

test('有来源缩略图（thumb-<原名>）就要标 ready，否则前端不取图', () => {
  const lib = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-reindex-'));
  ensureLayout(lib);
  // 迁移进来的素材：封面 + thumb-<原名>.jpg，缩略图不是自生成的 thumb.webp
  makeItem(lib, 'AW-0020', {
    meta: {
      title: '带来源缩略图的',
      origin: { system: 'bili', id: 'bilibili:BVx', platform: 'bilibili', thumbs: ['thumb-pic.png'] }
    }
  });
  fs.writeFileSync(path.join(itemDir(lib, 'AW-0020'), 'thumb-pic.png'), 'thumb');
  makeItem(lib, 'AW-0021', { meta: { title: '没有封面的' } });

  reindex(lib);
  const db = openDb(lib);
  assert.equal(getAsset(db, 'AW-0020').thumb, 'ready', '有来源缩略图 = 有图，前端才会去 /api/thumb');
  assert.equal(getAsset(db, 'AW-0021').thumb, 'none', '真没封面的才留 none');
  db.close();
  fs.rmSync(lib, { recursive: true, force: true });
});

test('再跑一遍是幂等的（没有变化就不重写）', () => {
  const lib = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-reindex-'));
  ensureLayout(lib);
  makeItem(lib, 'AW-0005', { meta: { title: '幂等' } });
  reindex(lib);
  const again = reindex(lib);
  assert.equal(again.added, 0);
  assert.equal(again.updated, 0);
  assert.equal(again.unchanged, 1);
  fs.rmSync(lib, { recursive: true, force: true });
});

test('半成品目录（没有 metadata.json）跳过并报出来，不挡其它素材', () => {
  const lib = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-reindex-'));
  ensureLayout(lib);
  makeItem(lib, 'AW-0010', { meta: { title: '好的' } });
  fs.mkdirSync(itemDir(lib, 'AW-0011'), { recursive: true });
  fs.writeFileSync(path.join(itemDir(lib, 'AW-0011'), 'half.png'), 'half');
  fs.mkdirSync(stageDirPath(lib, 'AW-0012'), { recursive: true });
  fs.writeFileSync(path.join(stageDirPath(lib, 'AW-0012'), 'x.png'), 'x');

  const report = reindex(lib);
  assert.equal(report.added, 1);
  assert.equal(report.skipped, 1);
  assert.deepEqual(report.skippedIds, ['AW-0011']);
  assert.equal(report.cleanedIncoming, 1, '启动时清掉 last crash 留下的暂存目录');
  assert.equal(fs.existsSync(stageDirPath(lib, 'AW-0012')), false);
  fs.rmSync(lib, { recursive: true, force: true });
});
