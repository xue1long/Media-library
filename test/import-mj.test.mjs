// 迁移工具的验收：只迁磁盘上真有的图、4 张成帧、标签映射、删除标记跳过、重复导入不新增。
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDb } from '../server/db.mjs';
import { importMj } from '../tools/import-mj.mjs';

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64'
);

let tmp;
let mjRoot;
let libraryDir;

function writeSample(id, { withFiles = true } = {}) {
  if (!withFiles) return;
  for (const sub of ['mid', 'thumbs']) {
    const dir = path.join(mjRoot, 'public', 'explore', sub);
    fs.mkdirSync(dir, { recursive: true });
    for (let i = 0; i < 4; i += 1) fs.writeFileSync(path.join(dir, `${id}_${i}.webp`), PNG);
  }
}

before(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-mj-'));
  mjRoot = path.join(tmp, 'mj');
  libraryDir = path.join(tmp, 'library');
  fs.mkdirSync(path.join(mjRoot, 'config'), { recursive: true });
  fs.mkdirSync(path.join(mjRoot, 'data', 'materials', 'items'), { recursive: true });
  fs.mkdirSync(path.join(mjRoot, 'public', 'materials'), { recursive: true });

  const sampleA = 'aaaaaaaa-1111-2222-3333-444444444444';
  const sampleB = 'bbbbbbbb-1111-2222-3333-444444444444';
  writeSample(sampleA);

  const yaml = [
    'source:',
    '  name: midjourney-explore',
    '  url: https://www.midjourney.com/explore?tab=top',
    '  license: 已获许可，可分发（署名 + 回链原站）',
    'jobs:',
    `  - id: ${sampleA}`,
    '    prompt: A cinematic portrait of a woman beside a black horse in a meadow',
    '    author: bykorolenko',
    '    aspect: "9:16"',
    '    version: "8.2"',
    '    enqueueTime: 1793618285105',
    '    batch: "2026-11-03"',
    '    thumbs:',
    ...Array.from({ length: 4 }, (_, i) => `      - thumbs/${sampleA}_${i}.webp`),
    '    mids:',
    ...Array.from({ length: 4 }, (_, i) => `      - mid/${sampleA}_${i}.webp`),
    `  - id: ${sampleB}`,
    '    prompt: An editorial poster of a colossal robed figure',
    '    author: iloha_38848',
    '    aspect: "2:3"',
    '    version: "8.2"',
    '    enqueueTime: 1793618333814',
    '    batch: "2026-11-03"',
    '    thumbs: []',
    '    mids: []'
  ].join('\n');
  fs.writeFileSync(path.join(mjRoot, 'config', 'explore.yaml'), yaml);
  fs.writeFileSync(path.join(mjRoot, 'config', 'explore-tags.json'), JSON.stringify({
    [sampleA]: { styles: ['摄影'], subjects: ['person'], topics: ['当代生活'], warnings: ['nsfw'] }
  }));

  fs.writeFileSync(path.join(mjRoot, 'public', 'materials', 'mat_1_1.webp'), PNG);
  fs.writeFileSync(path.join(mjRoot, 'data', 'materials', 'items', 'mat_1.json'), JSON.stringify({
    id: 'mat_1',
    prompt: '东方美学场景',
    images: [{ file: 'mat_1_1.webp', originalName: 'x.webp', prompt: 'lone swordsman in ivory robes --ar 3:4' }],
    tags: ['电影感'], styles: ['武侠'], subjects: ['person'], topics: ['古风'],
    author: '我', createdAt: 1793618285105, updatedAt: 1793618285105
  }));
  fs.writeFileSync(path.join(mjRoot, 'data', 'materials', 'items', 'mat_2.deleted.json'), JSON.stringify({
    id: 'mat_2', prompt: '已删除的素材', images: [], deletedAt: 1793618285105
  }));
});

after(() => { if (tmp) fs.rmSync(tmp, { recursive: true, force: true }); });

test('只迁磁盘上真有的样本，4 张成 4 帧，标签按三轴映射', async () => {
  const report = await importMj({ mjRoot, libraryDir });
  assert.equal(report.samples.imported, 1);
  assert.equal(report.samples.skippedNoImage, 1);
  assert.equal(report.samples.frames, 4);
  assert.equal(report.materials.imported, 1);
  assert.equal(report.materials.skippedNoImage, 0);
  assert.deepEqual(report.yamlWithoutDisk, ['bbbbbbbb-1111-2222-3333-444444444444']);
  assert.equal(report.source.materialsDeleted, 1, '带删除标记的素材不能迁进来');

  const db = openDb(libraryDir);
  const sample = db.prepare("SELECT * FROM assets WHERE origin LIKE '%mj-explore%'").get();
  const tags = JSON.parse(sample.tags);
  const frames = JSON.parse(sample.frames);
  const origin = JSON.parse(sample.origin);
  assert.equal(frames.length, 4);
  assert.deepEqual(tags.slice(0, 3), ['摄影', 'person', '当代生活']);
  assert.ok(tags.includes('MJ v8.2'), '版本要进标签');
  assert.equal(sample.collection, 'MJ 社区样本');
  assert.match(sample.license, /已获许可/);
  assert.match(sample.credit, /bykorolenko/);
  assert.match(sample.source, /midjourney\.com\/explore/);
  assert.equal(sample.title.length <= 41, true, '标题不超过 40 字（多一个省略号）');

  // 图片已经复制进库，origin 存相对库目录的路径、指向库内
  assert.equal(path.isAbsolute(origin.path), false, 'origin.path 存相对路径，库搬家不失效');
  assert.match(origin.path, /^items\/AW-\d+$/, '多帧素材也落自己的目录');
  for (const rel of origin.files) assert.ok(fs.existsSync(path.join(libraryDir, origin.path, rel)), '帧文件应在库内：' + rel);
  assert.ok(fs.existsSync(path.join(libraryDir, origin.path, 'frames')), '第 0 帧在根，其余帧进 frames/');
  assert.ok(fs.existsSync(path.join(libraryDir, origin.path, 'prompt.md')), '提示词是一个文件，能手改');

  const material = db.prepare("SELECT * FROM assets WHERE origin LIKE '%mj-materials%'").get();
  assert.equal(material.collection, '我的素材');
  assert.match(material.prompt, /lone swordsman/);
  assert.deepEqual(JSON.parse(material.tags), ['电影感', '武侠', 'person', '古风']);
  db.close();
});

test('重复导入是幂等的', async () => {
  const again = await importMj({ mjRoot, libraryDir });
  assert.equal(again.samples.imported, 0);
  assert.equal(again.samples.skippedDup, 1);
  assert.equal(again.samples.skippedNoImage, 1);
  assert.equal(again.materials.imported, 0);
  assert.equal(again.materials.skippedDup, 1);
});

test('--dry-run 不写库、不复制文件', async () => {
  const fresh = path.join(tmp, 'library-dry');
  const report = await importMj({ mjRoot, libraryDir: fresh, dryRun: true });
  assert.equal(report.samples.imported, 1);
  assert.equal(fs.existsSync(path.join(fresh, 'gallery')), false, 'dry-run 不能复制图片');
  const db = openDb(fresh);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM assets').get().c, 0);
  db.close();
});
