// 后端验收：扫描幂等、人工字段不被重扫覆盖、软删/恢复、彻底删除、缩略图、bootstrap 缓存。
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startServer } from '../server/index.mjs';

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64'
);

let tmp;
let app;
let eagle;
let library;

function writeItem({ id, name, withThumb, url, lastModified }) {
  const dir = path.join(eagle, 'images', id + '.info');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'pic.png'), PNG);
  if (withThumb) fs.writeFileSync(path.join(dir, 'pic_thumbnail.png'), PNG);
  fs.writeFileSync(path.join(dir, 'metadata.json'), JSON.stringify({
    id,
    name,
    size: PNG.length,
    btime: Date.now() - 86400000,
    mtime: lastModified,
    lastModified,
    ext: 'png',
    tags: ['样例'],
    folders: ['F1'],
    isDeleted: false,
    url,
    annotation: '',
    width: 1,
    height: 1,
    noThumbnail: !withThumb,
    palettes: [{ color: [251, 140, 111], ratio: 25 }]
  }));
}

const api = (p, init) => fetch('http://127.0.0.1:' + app.port + p, init);
const json = async (p, init) => {
  const r = await api(p, init);
  return { status: r.status, body: await r.json() };
};
const byOrigin = (assets, eagleId) => assets.find((a) => a.origin && a.origin.id === eagleId);

before(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-test-'));
  eagle = path.join(tmp, 'eagle');
  library = path.join(tmp, 'library');
  fs.mkdirSync(path.join(eagle, 'images'), { recursive: true });
  fs.writeFileSync(path.join(eagle, 'metadata.json'), JSON.stringify({
    folders: [{ id: 'F1', name: '主图', children: [] }]
  }));
  writeItem({ id: 'AAA', name: '样例甲', withThumb: true, url: 'https://example.com/a', lastModified: 1700000000000 });
  writeItem({ id: 'BBB', name: '样例乙', withThumb: false, url: '', lastModified: 1700000000000 });

  app = await startServer({ port: 0, libraryDir: library, eagleDir: eagle, seed: false, root: process.cwd() });
});

after(async () => {
  if (app) await app.close();
  if (tmp) fs.rmSync(tmp, { recursive: true, force: true });
});

test('扫描是幂等的：跑两次不再新增', async () => {
  const first = await json('/api/scan', { method: 'POST' });
  assert.equal(first.status, 200);
  assert.equal(first.body.added, 2);

  const second = await json('/api/scan', { method: 'POST' });
  assert.equal(second.body.added, 0);
  assert.equal(second.body.unchanged, 2);

  const boot = await json('/api/bootstrap');
  assert.equal(boot.body.assets.length, 2);
  assert.equal(boot.body.collections[0].name, '主图');
});

test('人工改过的字段不被重扫覆盖', async () => {
  const boot = await json('/api/bootstrap');
  const a = byOrigin(boot.body.assets, 'AAA');

  const patched = await json('/api/assets/' + a.id, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ title: '人工改过的标题' })
  });
  assert.equal(patched.status, 200);
  assert.equal(patched.body.title, '人工改过的标题');

  // Eagle 侧改名，重扫：标题保持人工值，其余字段照常更新。
  writeItem({ id: 'AAA', name: 'Eagle 里的新名字', withThumb: true, url: 'https://example.com/a2', lastModified: 1700000009999 });
  const rescan = await json('/api/scan', { method: 'POST' });
  assert.equal(rescan.body.dirtyKept, 1);

  const after = await json('/api/assets/' + a.id);
  assert.equal(after.body.title, '人工改过的标题');
  assert.equal(after.body.source, 'https://example.com/a2');
  assert.equal(after.body.origin.changed, true);
});

test('软删除可恢复，且不动原始数据', async () => {
  const boot = await json('/api/bootstrap');
  const b = byOrigin(boot.body.assets, 'BBB');

  await json('/api/assets/' + b.id + '/trash', { method: 'POST' });
  let after = await json('/api/bootstrap');
  assert.equal(after.body.assets.length, 1);
  assert.equal(after.body.trash.length, 1);
  assert.ok(fs.existsSync(path.join(eagle, 'images', 'BBB.info', 'pic.png')), 'Eagle 原图不得被动');

  await json('/api/assets/' + b.id + '/restore', { method: 'POST' });
  after = await json('/api/bootstrap');
  assert.equal(after.body.assets.length, 2);
});

test('彻底删除要先移入回收站，并清掉缩略图缓存', async () => {
  const boot = await json('/api/bootstrap');
  const b = byOrigin(boot.body.assets, 'BBB');

  const tooEarly = await json('/api/assets/' + b.id, { method: 'DELETE' });
  assert.equal(tooEarly.status, 409);

  const cached = path.join(library, 'thumbs', b.id + '.webp');
  fs.writeFileSync(cached, PNG); // 假装派生缓存存在
  await json('/api/assets/' + b.id + '/trash', { method: 'POST' });
  const purged = await json('/api/assets/' + b.id, { method: 'DELETE' });
  assert.equal(purged.status, 200);
  assert.equal(fs.existsSync(cached), false);

  const after = await json('/api/bootstrap');
  assert.equal(after.body.assets.length + after.body.trash.length, 1);
});

test('缩略图：复用 Eagle 自带的，且二次请求命中缓存', async () => {
  const boot = await json('/api/bootstrap');
  const a = byOrigin(boot.body.assets, 'AAA');

  const first = await api('/api/thumb/' + a.id);
  assert.equal(first.status, 200);
  assert.equal(first.headers.get('x-thumb-source'), 'eagle');
  const etag = first.headers.get('etag');
  await first.arrayBuffer();

  const second = await api('/api/thumb/' + a.id, { headers: { 'If-None-Match': etag } });
  assert.equal(second.status, 304);
});

test('bootstrap 走 gzip + ETag，刷新时 304', async () => {
  const first = await api('/api/bootstrap', { headers: { 'Accept-Encoding': 'gzip' } });
  assert.equal(first.status, 200);
  const etag = first.headers.get('etag');
  assert.ok(etag, 'bootstrap 必须带 ETag');
  await first.arrayBuffer();

  const second = await api('/api/bootstrap', { headers: { 'If-None-Match': etag } });
  assert.equal(second.status, 304);
});

test('集合可以新建、重命名、删除，坏名字被拒绝', async () => {
  const created = await json('/api/collections', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: '新集合' })
  });
  assert.equal(created.status, 201);

  const boot = await json('/api/bootstrap');
  const found = boot.body.collections.find((c) => c.name === '新集合');
  assert.ok(found, '空集合也要出现在 bootstrap 里');
  assert.equal(found.count, 0);

  const dup = await json('/api/collections', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: '新集合' })
  });
  assert.equal(dup.status, 409);

  const reserved = await json('/api/collections', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: '未分类' })
  });
  assert.equal(reserved.status, 400);

  const blank = await json('/api/collections', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: '   ' })
  });
  assert.equal(blank.status, 400);

  const renamed = await json('/api/collections/' + encodeURIComponent('新集合'), {
    method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: '改名集合' })
  });
  assert.equal(renamed.status, 200);
  assert.ok((await json('/api/bootstrap')).body.collections.some((c) => c.name === '改名集合'));

  const removed = await json('/api/collections/' + encodeURIComponent('改名集合'), { method: 'DELETE' });
  assert.equal(removed.status, 200);
  assert.equal(removed.body.movedAssets, 0);
  assert.ok(!(await json('/api/bootstrap')).body.collections.some((c) => c.name === '改名集合'));
});

test('集合重命名后重扫不会把名字改回去', async () => {
  const boot = await json('/api/bootstrap');
  assert.equal(boot.body.collections.find((c) => c.name === '主图').count, 1);

  const renamed = await json('/api/collections/' + encodeURIComponent('主图'), {
    method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: '主图 · 人工改名' })
  });
  assert.equal(renamed.status, 200);

  const rescan = await json('/api/scan', { method: 'POST' });
  assert.equal(rescan.status, 200);

  const after = await json('/api/bootstrap');
  assert.ok(after.body.collections.some((c) => c.name === '主图 · 人工改名'), '改名后的集合必须还在');
  assert.ok(!after.body.collections.some((c) => c.name === '主图'), 'Eagle 的旧文件夹名不应重新长出一个集合');
  assert.ok(after.body.assets.every((a) => a.collection === '主图 · 人工改名'));
});

test('删除集合时素材回到未分类', async () => {
  const removed = await json('/api/collections/' + encodeURIComponent('主图 · 人工改名'), { method: 'DELETE' });
  assert.equal(removed.status, 200);
  // 重扫把之前彻底删掉的 BBB 重新收了回来，所以这次是 2 条素材回到未分类。
  assert.equal(removed.body.movedAssets, 2);

  const after = await json('/api/bootstrap');
  assert.ok(after.body.assets.every((a) => a.collection === ''));
  assert.equal(after.body.collections.length, 0);
});

test('文件地址接口给的是真实绝对路径，文件不在时 404', async () => {
  const boot = await json('/api/bootstrap');
  const a = byOrigin(boot.body.assets, 'AAA');

  const ok = await json('/api/assets/' + a.id + '/file-path');
  assert.equal(ok.status, 200);
  assert.ok(ok.body.path.includes('AAA.info'), '路径应指向 Eagle 条目目录，实际 ' + ok.body.path);
  assert.ok(fs.existsSync(ok.body.path), '返回的路径必须真实存在');

  fs.renameSync(ok.body.path, ok.body.path + '.bak');
  const missing = await json('/api/assets/' + a.id + '/file-path');
  assert.equal(missing.status, 404);
  fs.renameSync(ok.body.path + '.bak', ok.body.path);

  const gone = await json('/api/assets/AW-9999/file-path');
  assert.equal(gone.status, 404);
});

test('种子素材的提示词、署名与授权不会被字段契约吞掉', async () => {
  // 这三项曾经因为表结构缺列而静默丢失：界面按 if (a.prompt) 渲染，少了就是整块消失。
  const seeded = await startServer({
    port: 0, libraryDir: path.join(tmp, 'library-seed'), eagleDir: eagle, seed: true, root: process.cwd()
  });
  try {
    const base = 'http://127.0.0.1:' + seeded.port;
    const boot = await (await fetch(base + '/api/bootstrap')).json();
    const withPrompt = boot.assets.filter((a) => a.prompt);
    assert.ok(withPrompt.length >= 10, '提示词必须完整落库，实际 ' + withPrompt.length + ' 条');
    assert.ok(withPrompt.every((a) => a.credit && a.license), 'CC BY 素材的署名与授权必须保留');

    const one = withPrompt[0];
    const patched = await fetch(base + '/api/assets/' + one.id, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt: '改过的提示词' })
    });
    assert.equal(patched.status, 200);
    assert.equal((await patched.json()).prompt, '改过的提示词');
  } finally {
    await seeded.close();
  }
});
