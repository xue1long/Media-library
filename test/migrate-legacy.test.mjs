// 老布局 → 一素材一目录的迁移：只搬指定集合、只复制不删除、重跑幂等、缺文件照实报（ADR 0028）。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDb, insertAsset, getAsset } from '../server/db.mjs';
import { ensureLayout, itemDir } from '../server/assetdir.mjs';
import { migrateCollection } from '../tools/migrate-legacy.mjs';

const baseAsset = (id, patch) => ({
  id, title: '第 ' + id + ' 条', type: 'doc', collection: '视频转录', tags: [], ext: 'MD', dims: '—',
  bytes: 0, createdAt: '2026-01-01T00:00:00', updatedAt: '2026-01-01T00:00:00', lastUsed: null,
  shotAt: null, author: '某UP', uses: 0, favorite: false, status: 'ready', version: 'v1', pages: null,
  duration: null, desc: '一条描述', source: 'https://example.com/x', prompt: null, credit: '', license: '',
  art: null, frames: [], src: null, colour: null, thumb: 'ready', body: null,
  importBatch: 'bili-2026-01-01', dirty: [], deletedAt: null, schemaVersion: 1, ...patch
});

function legacyRow({ lib, id, platform = 'bilibili', originId, files = [], body = null }) {
  const base = path.join(lib, 'gallery', 'bili', platform);
  for (const file of files) {
    fs.mkdirSync(path.dirname(path.join(base, file)), { recursive: true });
    fs.writeFileSync(path.join(base, file), 'img-' + file);
  }
  return baseAsset(id, {
    body,
    origin: { system: 'bili-fav', id: originId, platform: 'bilibili', path: base, files, thumbs: files.slice(), missing: false }
  });
}

function setup() {
  const lib = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-migrate-'));
  ensureLayout(lib);
  const db = openDb(lib);
  insertAsset(db, legacyRow({ lib, id: 'AW-0001', originId: 'bilibili:BV1', files: ['BV1.png'], body: '# 转录稿\n第一句' }));
  insertAsset(db, legacyRow({ lib, id: 'AW-0002', originId: 'bilibili:BV2', files: [] }));
  insertAsset(db, legacyRow({ lib, id: 'AW-0003', originId: 'bilibili:BV3', files: ['gone.png'] }));
  // 造一个"帧文件已经不在盘上"的素材：行还在，文件被删过
  fs.rmSync(path.join(lib, 'gallery', 'bili', 'bilibili', 'gone.png'), { force: true });
  insertAsset(db, baseAsset('AW-0004', {
    collection: 'MJ 社区样本',
    origin: { system: 'mj-explore', id: 'mj1', path: path.join(lib, 'gallery', 'mj'), files: ['a.webp'], thumbs: [], missing: false }
  }));
  db.close();
  return lib;
}

test('只搬指定集合：视频转录进目录，别的集合不动，只复制不删原件', () => {
  const lib = setup();
  const report = migrateCollection({ libraryDir: lib, collection: '视频转录' });
  assert.equal(report.collection, '视频转录');
  assert.equal(report.scanned, 3, '只扫视频转录这三条');
  assert.equal(report.migrated, 3);
  assert.equal(report.noFiles, 2, 'AW-0002 没有封面、AW-0003 的封面早就不在盘上：这两条只写元数据与正文');

  // AW-0001：封面在根、正文成文件、元数据成文件
  assert.ok(fs.existsSync(path.join(itemDir(lib, 'AW-0001'), 'BV1.png')));
  assert.equal(fs.readFileSync(path.join(itemDir(lib, 'AW-0001'), 'body.md'), 'utf8'), '# 转录稿\n第一句');
  assert.equal(fs.readFileSync(path.join(itemDir(lib, 'AW-0001'), 'desc.md'), 'utf8'), '一条描述');
  const meta = JSON.parse(fs.readFileSync(path.join(itemDir(lib, 'AW-0001'), 'metadata.json'), 'utf8'));
  assert.equal(meta.origin.path, 'items/AW-0001');
  assert.equal(meta.title, '第 AW-0001 条');

  // 索引跟着改：origin 指向素材目录，正文与人工字段原样
  const db = openDb(lib);
  const row = getAsset(db, 'AW-0001');
  assert.equal(row.origin.path, itemDir(lib, 'AW-0001'));
  assert.deepEqual(row.origin.files, ['BV1.png']);
  assert.equal(row.body, '# 转录稿\n第一句');
  assert.equal(row.title, '第 AW-0001 条');

  // 缺文件的：条目照搬，标 missing，不编造文件
  const missing = getAsset(db, 'AW-0003');
  assert.equal(missing.origin.missing, true);
  assert.deepEqual(missing.origin.files, []);
  assert.equal(report.missingFiles.length, 1);
  db.close();

  // 别的集合没有被碰
  assert.equal(fs.existsSync(itemDir(lib, 'AW-0004')), false);
  // 老文件还在（不删原件，验证后再清）
  assert.ok(fs.existsSync(path.join(lib, 'gallery', 'bili', 'bilibili', 'BV1.png')));
  fs.rmSync(lib, { recursive: true, force: true });
});

test('重跑幂等；dry-run 只统计不落盘', () => {
  const lib = setup();
  const dry = migrateCollection({ libraryDir: lib, collection: '视频转录', dryRun: true });
  assert.equal(dry.migrated, 3);
  assert.equal(fs.existsSync(itemDir(lib, 'AW-0001')), false, 'dry-run 不建素材目录');

  migrateCollection({ libraryDir: lib, collection: '视频转录' });
  const again = migrateCollection({ libraryDir: lib, collection: '视频转录' });
  assert.equal(again.migrated, 0);
  assert.equal(again.skippedExisting, 3);
  fs.rmSync(lib, { recursive: true, force: true });
});

test('--limit 先搬几条试水', () => {
  const lib = setup();
  const report = migrateCollection({ libraryDir: lib, collection: '视频转录', limit: 1 });
  assert.equal(report.migrated, 1);
  // listAssets 按 updatedAt 排，时间戳相同的顺序不确定：只验"恰好搬了一条"
  const dirs = ['AW-0001', 'AW-0002', 'AW-0003'].filter((id) => fs.existsSync(itemDir(lib, id)));
  assert.equal(dirs.length, 1);
  fs.rmSync(lib, { recursive: true, force: true });
});
