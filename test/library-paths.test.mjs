// 库搬家不失效：origin.path 落库存相对（库内），读出来拼绝对；库外的绝对路径原样保留。
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDb, getAsset, insertAsset, toStoredPath, toRuntimePath } from '../server/db.mjs';

let tmp;

before(() => { tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-paths-')); });
after(() => { fs.rmSync(tmp, { recursive: true, force: true }); });

const row = (db, id) => JSON.parse(db.prepare('SELECT origin FROM assets WHERE id = ?').get(id).origin);

function baseAsset(id, origin) {
  return {
    id, title: id, type: 'image', collection: '', tags: [], ext: 'JPG', dims: '1×1',
    bytes: 1, createdAt: '2026-01-01T00:00:00', updatedAt: '2026-01-01T00:00:00',
    source: 'test', origin, importBatch: 'test', dirty: [], deletedAt: null, schemaVersion: 1
  };
}

test('库内路径存相对、读绝对；库外路径原样保留', () => {
  const libraryDir = path.join(tmp, 'lib-a');
  const db = openDb(libraryDir);

  insertAsset(db, baseAsset('AW-1', { system: 'bili', id: 'b1', path: path.join(libraryDir, 'gallery', 'bili'), files: ['x.jpg'] }));
  insertAsset(db, baseAsset('AW-2', { system: 'eagle', id: 'e1', path: 'E:\\学龙.library\\images\\ABC.info', files: ['x.jpg'] }));
  insertAsset(db, baseAsset('AW-3', { system: 'upload', id: 'u1', path: path.join(libraryDir, 'uploads', 'AW-3'), file: 'a.png' }));

  // 落库形态：库内的两条是相对，库外那条仍是绝对（Eagle 库不跟着搬）。
  assert.equal(row(db, 'AW-1').path, 'gallery/bili');
  assert.equal(row(db, 'AW-3').path, 'uploads/AW-3');
  assert.equal(row(db, 'AW-2').path, 'E:\\学龙.library\\images\\ABC.info');

  // 读出来的形态：跟当前库目录一致。
  assert.equal(getAsset(db, 'AW-1').origin.path, path.join(libraryDir, 'gallery', 'bili'));
  assert.equal(getAsset(db, 'AW-2').origin.path, 'E:\\学龙.library\\images\\ABC.info');
  db.close();
});

test('整个库换目录后，同一条素材指向新目录', () => {
  const oldDir = path.join(tmp, 'lib-b');
  const db = openDb(oldDir);
  insertAsset(db, baseAsset('AW-9', { system: 'bili', id: 'b9', path: path.join(oldDir, 'gallery', 'mj'), files: ['f.jpg'] }));
  db.close();

  const newDir = path.join(tmp, 'lib-b-moved');
  fs.renameSync(oldDir, newDir);
  const moved = openDb(newDir);
  assert.equal(getAsset(moved, 'AW-9').origin.path, path.join(newDir, 'gallery', 'mj'));
  moved.close();
});

test('相对/绝对换算本身', () => {
  const lib = path.resolve(tmp, 'lib-c');
  assert.equal(toStoredPath(path.join(lib, 'gallery', 'bili'), lib), 'gallery/bili');
  assert.equal(toStoredPath(lib, lib), lib);                  // 库根本身不算「库内路径」，原样留
  assert.equal(toStoredPath('D:\\别的库\\x', lib), 'D:\\别的库\\x'); // 库外原样留
  assert.equal(toStoredPath('gallery/bili', lib), 'gallery/bili');   // 已经是相对就不动
  assert.equal(toRuntimePath('gallery/bili', lib), path.join(lib, 'gallery', 'bili'));
  assert.equal(toRuntimePath('D:\\别的库\\x', lib), 'D:\\别的库\\x');
});
