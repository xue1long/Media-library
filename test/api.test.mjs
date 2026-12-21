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
// 列表载荷不再带 origin（remote:true 代替），所以按扫描时记下的 id 找素材。
const ids = {};
const byOrigin = (assets, key) => assets.find((a) => a.id === ids[key]);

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
  ids.AAA = boot.body.assets.find((a) => a.title === '样例甲').id;
  ids.BBB = boot.body.assets.find((a) => a.title === '样例乙').id;
});

test('正文是人工字段：PATCH 能写入，列表载荷仍不带正文', async () => {
  const boot = await json('/api/bootstrap');
  const a = byOrigin(boot.body.assets, 'AAA');

  const patched = await json('/api/assets/' + a.id, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ body: '人工补上的正文。' })
  });
  assert.equal(patched.status, 200);
  assert.equal(patched.body.body, '人工补上的正文。');

  // 详情带正文，首屏列表不带（正文与提示词都靠点开时再取）。
  const detail = await json('/api/assets/' + a.id);
  assert.equal(detail.body.body, '人工补上的正文。');
  const listed = byOrigin((await json('/api/bootstrap')).body.assets, 'AAA');
  assert.equal('body' in listed, false);
});

test('正文整理：没配 LLM 提供商时拒绝，不改动任何字段', async () => {
  const boot = await json('/api/bootstrap');
  const a = byOrigin(boot.body.assets, 'AAA');
  await json('/api/assets/' + a.id, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ body: '待整理的正文。' })
  });

  const res = await api('/api/assets/' + a.id + '/tidy', { method: 'POST' });
  assert.equal(res.status, 400);
  const data = await res.json();
  assert.match(data.error, /LLM 提供商/);

  const after = await json('/api/assets/' + a.id);
  assert.equal(after.body.body, '待整理的正文。');
  assert.equal(after.body.bodyClean, null);
});

test('正文整理：配置好提供商后跑通链路，整理版写 bodyClean、原文不动', async () => {
  const boot = await json('/api/bootstrap');
  const a = byOrigin(boot.body.assets, 'AAA');
  const put = await json('/api/settings/llm', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ providers: [{ name: '假提供商', base_url: 'https://fake.llm', model: 'fake-model', api_key: 'k' }] })
  });
  assert.equal(put.status, 200);

  // 只拦假提供商的请求，本机接口照常走真 fetch。
  const realFetch = globalThis.fetch;
  let asked = null;
  globalThis.fetch = async (url, init) => {
    if (String(url).startsWith('https://fake.llm')) {
      asked = JSON.parse(init.body);
      return new Response(JSON.stringify({ choices: [{ message: { content: '## 结论\n- 整理好了' } }] }), {
        status: 200, headers: { 'Content-Type': 'application/json' }
      });
    }
    return realFetch(url, init);
  };
  try {
    const res = await api('/api/assets/' + a.id + '/tidy', { method: 'POST' });
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.bodyClean, '## 结论\n- 整理好了');
    assert.equal(data.truncated, false);
    assert.equal(asked.model, 'fake-model');
    assert.match(asked.messages[0].content, /口播噪音/);
  } finally {
    globalThis.fetch = realFetch;
  }

  const after = await json('/api/assets/' + a.id);
  assert.equal(after.body.bodyClean, '## 结论\n- 整理好了');
  assert.equal(after.body.body, '待整理的正文。');
});

test('评分是 0–5 的人工字段：越界夹住，持久化', async () => {
  const boot = await json('/api/bootstrap');
  const a = byOrigin(boot.body.assets, 'AAA');
  const patch = (value) => json('/api/assets/' + a.id, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ rating: value })
  });

  assert.equal((await patch(4)).body.rating, 4);
  assert.equal((await patch(9)).body.rating, 5, '超过 5 夹到 5');
  assert.equal((await patch(-3)).body.rating, 0, '负数归零');
  assert.equal((await patch('abc')).body.rating, 0, '非数字归零');

  const after = await json('/api/assets/' + a.id);
  assert.equal(after.body.rating, 0);
  assert.equal((await patch(3)).body.rating, 3);
});

test('批量写评分/收藏：一次请求逐条落库，陌生编号单独报出来，没传的字段不动', async () => {
  const boot = await json('/api/bootstrap');
  const two = [byOrigin(boot.body.assets, 'AAA').id, byOrigin(boot.body.assets, 'BBB').id];
  const bulk = (body) => json('/api/assets/bulk', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  });

  const rated = await bulk({ ids: two.concat(['NO-SUCH-ID']), rating: 4 });
  assert.equal(rated.status, 200);
  assert.equal(rated.body.updated, 2, '两条写进去');
  assert.deepEqual(rated.body.failed, ['NO-SUCH-ID'], '陌生编号单独报，不影响别的条目');

  const first = await json('/api/assets/' + two[0]);
  assert.equal(first.body.rating, 4);
  assert.equal(first.body.favorite, false, '没传的字段原样保留');

  await bulk({ ids: two, favorite: true });
  const second = await json('/api/assets/' + two[1]);
  assert.equal(second.body.favorite, true);
  assert.equal(second.body.rating, 4, '收藏不动评分');

  assert.equal((await bulk({ ids: two, rating: 0 })).body.updated, 2);
  assert.equal((await json('/api/assets/' + two[0])).body.rating, 0, '0 分 = 未评分，能写回去');

  assert.equal((await bulk({ ids: [] })).status, 400, '空清单直接拒');
  assert.equal((await bulk({ ids: two })).status, 400, '没有要改的字段也拒');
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

  const cached = path.join(library, 'thumbs', b.id + '#0.webp');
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
  assert.equal(first.headers.get('x-thumb-source'), 'source');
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

test('多帧素材按帧取缩略图与原文件；提示词检索走服务端', async () => {
  const { insertAsset } = await import('../server/db.mjs');
  // 放在库内，顺便验证彻底删除会连帧文件一起清掉。
  const dir = path.join(library, 'gallery', 'test');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'frame0.png'), PNG);
  fs.writeFileSync(path.join(dir, 'frame1.png'), PNG);

  insertAsset(app.db, {
    id: 'AW-8001',
    title: '多帧样例',
    type: 'image',
    collection: 'AI 生图参考',
    tags: ['Imge-2', '3D 渲染'],
    ext: 'PNG',
    dims: '10 × 10',
    bytes: PNG.length,
    createdAt: '2026-01-01T00:00:00',
    updatedAt: '2026-01-01T00:00:00',
    favorite: false,
    status: 'ready',
    desc: '',
    source: 'https://example.com/multi',
    prompt: '一只毛绒鲸鱼在东京高层工作室里画机械蝴蝶',
    credit: '样例作者 · 提示词生图集',
    license: 'CC BY 4.0',
    frames: [0, 1],
    thumb: 'ready',
    origin: { system: 'gallery', id: 'prompts:test-1', path: dir, files: ['frame0.png', 'frame1.png'], thumbs: ['frame0.png', 'frame1.png'] },
    dirty: [],
    deletedAt: null,
    schemaVersion: 1
  });

  const f0 = await api('/api/thumb/AW-8001?frame=0');
  assert.equal(f0.status, 200);
  assert.equal(f0.headers.get('x-thumb-source'), 'source');
  await f0.arrayBuffer();

  const f1 = await api('/api/file/AW-8001?frame=1');
  assert.equal(f1.status, 200);
  assert.equal(f1.headers.get('content-type'), 'image/png');
  await f1.arrayBuffer();

  const over = await api('/api/thumb/AW-8001?frame=9');
  assert.equal(over.status, 404);

  const hit = await json('/api/search?q=' + encodeURIComponent('机械蝴蝶'));
  assert.equal(hit.status, 200);
  assert.ok(hit.body.ids.includes('AW-8001'), '提示词命中应由服务端返回');

  const miss = await json('/api/search?q=' + encodeURIComponent('不存在的词'));
  assert.deepEqual(miss.body.ids, []);

  // 彻底删除：库里这一条的帧文件要清掉，不留孤儿。
  await json('/api/assets/AW-8001/trash', { method: 'POST' });
  const purged = await json('/api/assets/AW-8001', { method: 'DELETE' });
  assert.equal(purged.status, 200);
  assert.equal(fs.existsSync(path.join(dir, 'frame0.png')), false);
  assert.equal(fs.existsSync(path.join(dir, 'frame1.png')), false);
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
    // 提示词太大（生图集 1390 万字），不进首屏快照，只按 id 取。
    assert.ok(boot.assets.every((a) => !('prompt' in a)), 'bootstrap 不应携带提示词');

    const candidates = boot.assets.filter((a) => a.credit && a.license);
    assert.ok(candidates.length >= 10, '署名与授权必须完整落库，实际 ' + candidates.length + ' 条');

    const one = boot.assets.find((a) => a.id === 'AW-3101');
    const full = await (await fetch(base + '/api/assets/' + one.id)).json();
    assert.ok(full.prompt && full.prompt.length > 20, '完整详情必须带提示词');
    assert.ok(full.credit && full.license, 'CC BY 素材的署名与授权必须保留');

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

test('来源监控：Midjourney 探索榜只有一个，来源与集合由服务端定', async () => {
  const added = await json('/api/watch', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ kind: 'board', platform: 'midjourney', collection: '随便什么', intervalHours: 24 })
  });
  assert.equal(added.status, 201);
  assert.equal(added.body.target.kind, 'board');
  assert.equal(added.body.target.platform, 'midjourney');
  assert.equal(added.body.target.sourceId, 'mj-explore');
  assert.equal(added.body.target.collection, 'MJ 社区样本', '集合写死，页面传的不认');
  assert.equal(added.body.target.intervalHours, 24);

  const dup = await json('/api/watch', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ kind: 'board' })
  });
  assert.equal(dup.status, 409, '榜只有一个，重复添加要拦下');

  // 收拾干净：别让 60 秒后的定时器真的去联网采一轮。
  await json('/api/watch/' + added.body.target.id, { method: 'DELETE' });
});
