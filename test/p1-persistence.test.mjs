import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startServer } from '../server/index.mjs';
import { getAsset, insertAsset } from '../server/db.mjs';
import { itemDir, trashDirPath, writeMetaIn, writeTextsIn } from '../server/assetdir.mjs';

async function fixture(t) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-persistence-'));
  const library = path.join(tmp, 'library');
  const app = await startServer({
    port: 0, host: '127.0.0.1', root: process.cwd(), libraryDir: library,
    privateDir: path.join(tmp, 'private'), pluginsDir: path.join(tmp, 'plugins'),
    poolsDir: path.join(tmp, 'pools'), seed: false, watch: false
  });
  t.after(async () => {
    await app.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  });
  async function request(method, endpoint, data) {
    const response = await fetch(app.url + '/api/' + endpoint, {
      method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data)
    });
    return { status: response.status, body: await response.json() };
  }
  assert.equal((await request('POST', 'collections', { name: 'Before' })).status, 201);
  function add(id, legacy = false) {
    const meta = { id, title: 'Original', collection: 'Before', type: 'doc', rating: 1 };
    const texts = { body: 'Original body', desc: 'Original description' };
    insertAsset(app.db, { ...meta, ...texts });
    const dir = itemDir(library, id);
    if (!legacy) {
      fs.mkdirSync(dir);
      writeMetaIn(dir, { ...meta, extra: 'keep me' });
      writeTextsIn(dir, texts);
    }
    return dir;
  }
  return { db: app.db, library, request, add };
}

const readMeta = (dir) => fs.readFileSync(path.join(dir, 'metadata.json'));
const collection = (dir) => JSON.parse(readMeta(dir)).collection;

// 在原子替换这一步失败，验证之前已经写入的文件也会回滚。
function failReplace(t, file) {
  const rename = fs.renameSync;
  t.mock.method(fs, 'renameSync', (from, to) => {
    if (to === file) throw new Error('模拟文件替换失败');
    return rename(from, to);
  });
}

test('单条编辑写入第二份长文本失败，恢复旧元数据、已删除的正文和索引', async (t) => {
  const { db, request, add } = await fixture(t);
  const id = 'AW-0001';
  const dir = add(id);
  const before = getAsset(db, id);
  const meta = readMeta(dir);
  failReplace(t, path.join(dir, 'desc.md'));
  const result = await request('PATCH', 'assets/' + id, { title: 'Changed', body: '', desc: 'Changed' });
  assert.equal(result.status, 500);
  assert.deepEqual(getAsset(db, id), before);
  assert.deepEqual(readMeta(dir), meta);
  assert.equal(fs.readFileSync(path.join(dir, 'body.md'), 'utf8'), before.body);
  assert.equal(fs.readFileSync(path.join(dir, 'desc.md'), 'utf8'), before.desc);
  assert.ok(!fs.readdirSync(dir).some((file) => file.endsWith('.tmp')));
});

test('单条编辑索引失败时撤销已写入的文件，包括新建的提示词', async (t) => {
  const { db, request, add } = await fixture(t);
  const id = 'AW-0001';
  const dir = add(id);
  const before = getAsset(db, id);
  const meta = readMeta(dir);
  db.exec("CREATE TRIGGER reject_edit BEFORE UPDATE ON assets BEGIN SELECT RAISE(ABORT, 'fail'); END");
  const result = await request('PATCH', 'assets/' + id, { title: 'Changed', body: 'Changed', prompt: 'New' });
  assert.equal(result.status, 500);
  assert.deepEqual(getAsset(db, id), before);
  assert.deepEqual(readMeta(dir), meta);
  assert.equal(fs.readFileSync(path.join(dir, 'body.md'), 'utf8'), before.body);
  assert.ok(!fs.existsSync(path.join(dir, 'prompt.md')));
});

test('批量编辑只提交成功项，拒绝回收站素材并兼容旧布局', async (t) => {
  const { db, request, add } = await fixture(t);
  const failed = add('AW-0001');
  const good = add('AW-0002');
  add('AW-0003');
  const legacy = add('AW-0004', true);
  assert.equal((await request('POST', 'assets/AW-0003/trash')).status, 200);
  const trashed = getAsset(db, 'AW-0003');
  const rejected = await request('PATCH', 'assets/AW-0003', { title: 'Changed' });
  assert.ok([404, 409].includes(rejected.status));
  const before = getAsset(db, 'AW-0001');
  failReplace(t, path.join(failed, 'metadata.json'));
  const result = await request('POST', 'assets/bulk', {
    ids: ['AW-0001', 'AW-0002', 'AW-0003', 'AW-0004'], rating: 5, favorite: true
  });
  assert.deepEqual(result.body, { updated: 2, failed: ['AW-0001', 'AW-0003'] });
  assert.deepEqual(getAsset(db, 'AW-0001'), before);
  assert.deepEqual(getAsset(db, 'AW-0003'), trashed);
  assert.equal(JSON.parse(readMeta(good)).rating, 5);
  assert.equal(getAsset(db, 'AW-0002').favorite, true);
  assert.equal(getAsset(db, 'AW-0004').rating, 5);
  assert.ok(!fs.existsSync(legacy));
});

test('集合改名同步普通和回收站成员，重建索引后保留新名称', async (t) => {
  const { db, library, request, add } = await fixture(t);
  const active = add('AW-0001');
  add('AW-0002');
  add('AW-0003', true);
  await request('POST', 'assets/AW-0002/trash');
  const trashed = trashDirPath(library, 'AW-0002');
  const renamed = await request('PATCH', 'collections/Before', { name: 'After' });
  assert.equal(renamed.status, 200);
  assert.equal(collection(active), 'After');
  assert.equal(collection(trashed), 'After');
  assert.equal(getAsset(db, 'AW-0003').collection, 'After');
  assert.equal((await request('POST', 'reindex')).status, 200);
  assert.equal(getAsset(db, 'AW-0001').collection, 'After');
  assert.equal(getAsset(db, 'AW-0002').collection, 'After');
  assert.ok(getAsset(db, 'AW-0002').deletedAt);
  assert.deepEqual(JSON.parse(readMeta(library)).collections.map((c) => c.name), ['After']);
});

for (const target of ['回收站成员', '库根']) {
  test('集合改名写入' + target + '失败，恢复所有成员和集合索引', async (t) => {
    const { db, library, request, add } = await fixture(t);
    const active = add('AW-0001');
    add('AW-0002');
    await request('POST', 'assets/AW-0002/trash');
    const trashed = trashDirPath(library, 'AW-0002');
    const original = readMeta(library);
    failReplace(t, path.join(target === '库根' ? library : trashed, 'metadata.json'));
    const result = await request('PATCH', 'collections/Before', { name: 'After' });
    assert.equal(result.status, 500);
    assert.deepEqual(readMeta(library), original);
    assert.equal(collection(active), 'Before');
    assert.equal(collection(trashed), 'Before');
    assert.equal(getAsset(db, 'AW-0001').collection, 'Before');
    assert.equal(getAsset(db, 'AW-0002').collection, 'Before');
    assert.equal(db.prepare('SELECT name FROM collections').get().name, 'Before');
  });
}
