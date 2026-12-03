// 新写入路径的端到端验收：上传直接长成 items/<ID>/ 素材目录，编辑落 metadata.json 与长文本文件，
// 回收站就是移目录，集合写穿库根 metadata.json（ADR 0028）。
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startServer } from '../server/index.mjs';

// 8×8 真图：缩略图要真的能被 sharp 处理，1×1 的占位图在某些版本里会被当成损坏文件。
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAYAAADED76LAAAAHUlEQVQoU2NkYGD4z0AEYBxVSFJIGBoaGhgAANuTBAFXV9ZzAAAAAElFTkSuQmCC',
  'base64'
);

let tmp;
let app;
let library;
let poolsDir;
let id;

const api = (p, init) => fetch('http://127.0.0.1:' + app.port + p, init);
const json = async (p, init) => {
  const r = await api(p, init);
  return { status: r.status, body: await r.json() };
};
const itemPath = (...parts) => path.join(library, 'items', id, ...parts);
const readMeta = () => JSON.parse(fs.readFileSync(itemPath('metadata.json'), 'utf8'));
const libraryMeta = () => JSON.parse(fs.readFileSync(path.join(library, 'metadata.json'), 'utf8'));

before(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-assetdir-api-'));
  library = path.join(tmp, 'library');
  // 打标会写池文件：给测试一份临时池，别污染仓库里的 pools/
  poolsDir = path.join(tmp, 'pools');
  fs.mkdirSync(poolsDir, { recursive: true });
  for (const file of fs.readdirSync(path.join(process.cwd(), 'pools'))) {
    fs.copyFileSync(path.join(process.cwd(), 'pools', file), path.join(poolsDir, file));
  }
  app = await startServer({ port: 0, libraryDir: library, eagleDir: path.join(tmp, 'eagle'), poolsDir, seed: false, root: process.cwd(), watch: false });
});

after(async () => {
  if (app) await app.close();
  if (tmp) fs.rmSync(tmp, { recursive: true, force: true });
});

test('上传直接落成 items/<ID>/ 素材目录：原图 + metadata.json', async () => {
  const r = await api('/api/assets?name=demo.png&collection=测试集', { method: 'POST', body: PNG });
  assert.equal(r.status, 201);
  const asset = await r.json();
  id = asset.id;
  assert.match(id, /^AW-\d{4}$/, '编号是 AW-四位');
  // 接口对外给的是拼回绝对的运行期路径；落库形态是相对的（见 library-paths 测试）。
  assert.equal(path.resolve(asset.origin.path), itemPath(), 'origin.path 指向素材目录');

  assert.ok(fs.existsSync(itemPath('demo.png')), '原图放在素材目录里，保留原文件名');
  assert.ok(fs.existsSync(itemPath('metadata.json')));
  const meta = readMeta();
  assert.equal(meta.id, id);
  assert.equal(meta.title, 'demo');
  assert.equal(meta.collection, '测试集');
  assert.equal(meta.bytes, undefined, '派生值（bytes）不写进 metadata.json');

  // 暂存目录不许留渣
  assert.equal(fs.existsSync(path.join(library, '.incoming', id)), false);
  // 编号计数器落在库根 metadata.json，索引删了也还在
  assert.equal(libraryMeta().lastId, Number(id.slice(3)));
});

test('编辑落文件：标题进 metadata.json，描述进 desc.md，标签进 metadata.json', async () => {
  const r = await json('/api/assets/' + id, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ title: '改过的标题', desc: '一句话说明', tags: ['示例'] })
  });
  assert.equal(r.status, 200);

  const meta = readMeta();
  assert.equal(meta.title, '改过的标题');
  assert.deepEqual(meta.tags, ['示例']);
  assert.equal(meta.desc, undefined, '长文本不塞进 JSON');
  assert.equal(fs.readFileSync(itemPath('desc.md'), 'utf8'), '一句话说明');

  // 清空描述 = 删掉文件，而不是留一个空文件
  await json('/api/assets/' + id, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ desc: '' })
  });
  assert.equal(fs.existsSync(itemPath('desc.md')), false);
});

test('缩略图缓存跟着素材走：落在 items/<ID>/thumb.webp', async () => {
  const r = await api('/api/thumb/' + id);
  assert.equal(r.status, 200);
  assert.ok(fs.existsSync(itemPath('thumb.webp')), '缩略图在素材目录里，不在 library/thumbs/');
});

test('回收站是移目录：移入 .trash/、恢复移回来、彻底删除才真删', async () => {
  let r = await json('/api/assets/' + id + '/trash', { method: 'POST' });
  assert.equal(r.status, 200);
  assert.ok(r.body.deletedAt, '索引里记删除时间');
  assert.equal(fs.existsSync(itemPath()), false);
  assert.ok(fs.existsSync(path.join(library, '.trash', id, 'metadata.json')), '素材目录整个移进回收站');

  r = await json('/api/assets/' + id + '/restore', { method: 'POST' });
  assert.equal(r.status, 200);
  assert.ok(fs.existsSync(itemPath('metadata.json')), '恢复 = 移回来，内容还在');
  assert.equal(readMeta().title, '改过的标题');

  r = await json('/api/assets/' + id, { method: 'DELETE' });
  assert.equal(r.status, 409, '没进回收站不许直接删');

  await json('/api/assets/' + id + '/trash', { method: 'POST' });
  r = await json('/api/assets/' + id, { method: 'DELETE' });
  assert.equal(r.status, 200);
  assert.equal(fs.existsSync(path.join(library, '.trash', id)), false, '彻底删除连素材目录一起删');
});

test('手改文件之后重建索引：网页看到的就是文件里写的，未知字段还在', async () => {
  const r = await api('/api/assets?name=hand.png', { method: 'POST', body: PNG });
  assert.equal(r.status, 201);
  const asset = await r.json();
  const dir = path.join(library, 'items', asset.id);
  const meta = JSON.parse(fs.readFileSync(path.join(dir, 'metadata.json'), 'utf8'));
  fs.writeFileSync(path.join(dir, 'metadata.json'), JSON.stringify({ ...meta, title: '手改的标题', mood: '手加的字段' }));
  fs.writeFileSync(path.join(dir, 'body.md'), '手写的正文');

  const report = await json('/api/reindex', { method: 'POST' });
  assert.equal(report.status, 200);
  assert.ok(report.body.updated >= 1);

  const got = await json('/api/assets/' + asset.id);
  assert.equal(got.body.title, '手改的标题', '索引要跟着文件走');
  assert.equal(got.body.body, '手写的正文', '长文本文件也要被读进索引');
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'metadata.json'), 'utf8')).mood, '手加的字段', '重建不擦未知字段');
});

test('集合写穿库根 metadata.json：换台机器打开还在', async () => {
  // 上传时带的集合要先真实存在（侧栏集合是集合表，不是素材字段的副产物）
  const first = await json('/api/collections', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: '测试集' })
  });
  assert.equal(first.status, 201);

  const created = await json('/api/collections', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: '穿搭' })
  });
  assert.equal(created.status, 201);
  let names = (libraryMeta().collections || []).map((c) => c.name);
  assert.deepEqual(names, ['测试集', '穿搭']);

  await json('/api/collections/' + encodeURIComponent('穿搭'), {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: '穿搭灵感' })
  });
  names = (libraryMeta().collections || []).map((c) => c.name);
  assert.deepEqual(names, ['测试集', '穿搭灵感'], '改名同步到库里');

  await json('/api/collections/' + encodeURIComponent('穿搭灵感'), { method: 'DELETE' });
  names = (libraryMeta().collections || []).map((c) => c.name);
  assert.deepEqual(names, ['测试集']);
});
