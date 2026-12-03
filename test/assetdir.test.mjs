// 素材目录（一素材一目录）的读写契约：原子写入、未知字段保留、回收站、编号不复用。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  ITEMS, INCOMING, TRASH, META_FILE, TEXT_FILES,
  ensureLayout, itemDir, stageDirPath, stage, commit, abort,
  readItem, readMeta, writeMeta, writeTexts, listItemIds, listFiles,
  cleanIncoming, moveToTrash, restoreFromTrash, removeFromTrash,
  readLibraryMeta, writeLibraryMeta, nextId, maxItemId
} from '../server/assetdir.mjs';

function tmpLibrary() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-assetdir-'));
  ensureLayout(dir);
  return dir;
}

test('写入走暂存目录，commit 后目录出现、暂存不留渣', () => {
  const lib = tmpLibrary();
  const staged = stage(lib, 'AW-0001');
  assert.equal(staged, stageDirPath(lib, 'AW-0001'));
  assert.throws(() => writeMeta(lib, 'AW-0001', {}), /素材目录不存在/, '正式目录还没出现，写它要报错');
  fs.writeFileSync(path.join(staged, 'pic.png'), 'png-bytes');
  // 暂存里先写元数据，再整体 commit
  fs.writeFileSync(path.join(staged, META_FILE), '{"id":"AW-0001"}');
  commit(lib, 'AW-0001');

  assert.ok(fs.existsSync(itemDir(lib, 'AW-0001')));
  assert.equal(fs.existsSync(stageDirPath(lib, 'AW-0001')), false);
  assert.equal(fs.readFileSync(path.join(itemDir(lib, 'AW-0001'), 'pic.png'), 'utf8'), 'png-bytes');
  assert.deepEqual(readItem(lib, 'AW-0001').files.sort(), ['metadata.json', 'pic.png']);
  assert.throws(() => commit(lib, 'AW-0001'), /没有待提交/);
  assert.throws(() => stage(lib, 'AW-0001'), /素材已存在/);
  fs.rmSync(lib, { recursive: true, force: true });
});

test('元数据合并写回：未知键原样保留，人能读', () => {
  const lib = tmpLibrary();
  stage(lib, 'AW-0002');
  fs.writeFileSync(path.join(stageDirPath(lib, 'AW-0002'), META_FILE), JSON.stringify({ id: 'AW-0002', title: '旧标题', mood: '以后加的字段' }));
  commit(lib, 'AW-0002');

  const merged = writeMeta(lib, 'AW-0002', { title: '新标题', tags: ['舞蹈'] });
  assert.equal(merged.title, '新标题');
  assert.equal(merged.mood, '以后加的字段', '认不出的键必须留着');
  const onDisk = JSON.parse(fs.readFileSync(path.join(itemDir(lib, 'AW-0002'), META_FILE), 'utf8'));
  assert.deepEqual(onDisk.tags, ['舞蹈']);
  assert.equal(onDisk.mood, '以后加的字段');
  assert.ok(fs.readFileSync(path.join(itemDir(lib, 'AW-0002'), META_FILE), 'utf8').includes('\n  "title"'), '要缩进排版，手改才舒服');
  assert.deepEqual(listFiles(itemDir(lib, 'AW-0002')).filter((f) => f.endsWith('.tmp')), [], '不许留下临时文件');
  fs.rmSync(lib, { recursive: true, force: true });
});

test('长文本各自一个文件；清空会删文件而不是写空文件', () => {
  const lib = tmpLibrary();
  stage(lib, 'AW-0003');
  commit(lib, 'AW-0003');

  writeTexts(lib, 'AW-0003', { body: '# 转录稿\n第一句', prompt: '一只猫', desc: '' });
  assert.equal(fs.readFileSync(path.join(itemDir(lib, 'AW-0003'), TEXT_FILES.body), 'utf8'), '# 转录稿\n第一句');
  assert.ok(fs.existsSync(path.join(itemDir(lib, 'AW-0003'), TEXT_FILES.prompt)));
  assert.equal(fs.existsSync(path.join(itemDir(lib, 'AW-0003'), TEXT_FILES.desc)), false, '空描述不该产生空文件');

  assert.deepEqual(readItem(lib, 'AW-0003').texts, { body: '# 转录稿\n第一句', prompt: '一只猫' });

  writeTexts(lib, 'AW-0003', { body: '   ' });
  assert.equal(fs.existsSync(path.join(itemDir(lib, 'AW-0003'), TEXT_FILES.body)), false, '空格内容等于空');
  assert.deepEqual(readItem(lib, 'AW-0003').texts, { prompt: '一只猫' });
  fs.rmSync(lib, { recursive: true, force: true });
});

test('崩溃残渣：.incoming/ 里的目录不算素材，启动能清掉', () => {
  const lib = tmpLibrary();
  fs.mkdirSync(path.join(lib, INCOMING, 'AW-0004'), { recursive: true });
  fs.writeFileSync(path.join(lib, INCOMING, 'AW-0004', 'x.png'), 'half');
  assert.deepEqual(listItemIds(lib), []);
  assert.equal(cleanIncoming(lib), 1);
  assert.equal(fs.existsSync(path.join(lib, INCOMING, 'AW-0004')), false);
  fs.rmSync(lib, { recursive: true, force: true });
});

test('回收站就是移目录，移回来还是原来那条', () => {
  const lib = tmpLibrary();
  stage(lib, 'AW-0005');
  fs.writeFileSync(path.join(stageDirPath(lib, 'AW-0005'), META_FILE), '{"id":"AW-0005","title":"要删的"}');
  commit(lib, 'AW-0005');
  writeTexts(lib, 'AW-0005', { body: '正文还在' });

  assert.equal(moveToTrash(lib, 'AW-0005'), true);
  assert.deepEqual(listItemIds(lib), []);
  assert.ok(fs.existsSync(path.join(lib, TRASH, 'AW-0005')));

  assert.equal(restoreFromTrash(lib, 'AW-0005'), true);
  assert.equal(readMeta(lib, 'AW-0005').title, '要删的');
  assert.equal(readItem(lib, 'AW-0005').texts.body, '正文还在');

  moveToTrash(lib, 'AW-0005');
  assert.equal(removeFromTrash(lib, 'AW-0005'), true);
  assert.equal(fs.existsSync(path.join(lib, TRASH, 'AW-0005')), false);
  fs.rmSync(lib, { recursive: true, force: true });
});

test('编号只增不减：删掉最新一条也不复用', () => {
  const lib = tmpLibrary();
  assert.equal(nextId(lib), 'AW-0001');
  stage(lib, 'AW-0001'); commit(lib, 'AW-0001');
  assert.equal(nextId(lib), 'AW-0002');
  moveToTrash(lib, 'AW-0001');
  assert.equal(maxItemId(lib), 0, '盘上没有素材目录了');
  assert.equal(nextId(lib), 'AW-0003', '计数器从库级 metadata.json 读，不用重算');
  assert.equal(readLibraryMeta(lib).lastId, 3);
  writeLibraryMeta(lib, { collections: [{ name: '示例', sort: 10 }] });
  assert.deepEqual(readLibraryMeta(lib).collections, [{ name: '示例', sort: 10 }]);
  assert.equal(nextId(lib, 41), 'AW-0042', 'floor 用来补索引里的号段');
  fs.rmSync(lib, { recursive: true, force: true });
});

test('没有 metadata.json 的目录也能读（扫描要能跳过半成品）', () => {
  const lib = tmpLibrary();
  fs.mkdirSync(itemDir(lib, 'AW-0007'), { recursive: true });
  fs.writeFileSync(path.join(itemDir(lib, 'AW-0007'), 'pic.jpg'), 'jpg');
  assert.equal(readMeta(lib, 'AW-0007'), null);
  assert.deepEqual(listItemIds(lib), ['AW-0007']);
  assert.equal(readMeta(lib, 'AW-9999'), null);
  fs.rmSync(lib, { recursive: true, force: true });
});
