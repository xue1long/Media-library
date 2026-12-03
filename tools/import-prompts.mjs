// 把 ai-image-gallery 仓库里的「提示词生图集」导进本库的 AI 生图参考集合。
// 数据源只读（gallery.db），不复制图片：origin 指向仓库里的原图与自带缩略图。
// 模型与分类作为标签写入；一条提示词的多张成图是一条素材的多个帧（ADR 0002）。
//
//   node tools/import-prompts.mjs            正常导入
//   node tools/import-prompts.mjs --dry-run  只统计，不写库
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { openDb, nextId, insertAsset, transaction, ensureCollection, localIso } from '../server/db.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const libraryDir = process.env.LIB_DIR || path.join(root, 'library');
const galleryDb = process.env.GALLERY_DB;
if (!galleryDb) {
  console.error('没有配置提示词生图集数据源。用法：\n  GALLERY_DB=<ai-image-gallery/gallery.db 路径> node tools/import-prompts.mjs [--dry-run]');
  process.exit(1);
}
const COLLECTION = process.env.COLLECTION || 'AI 生图参考';
const DRY = process.argv.includes('--dry-run');

if (!fs.existsSync(galleryDb)) {
  console.error('找不到 gallery.db：' + galleryDb);
  process.exit(1);
}
const galleryRoot = path.dirname(galleryDb);

const db = openDb(libraryDir);
const src = new DatabaseSync(galleryDb, { readOnly: true });

const MIME_EXT = { 'image/jpeg': 'JPG', 'image/png': 'PNG', 'image/webp': 'WEBP', 'image/avif': 'AVIF', 'image/gif': 'GIF' };

function isoOf(date) {
  const value = String(date || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}/.test(value)) return localIso();
  return value.length === 10 ? value + 'T00:00:00' : value.replace(' ', 'T').slice(0, 19);
}

console.log('读取 ' + galleryDb + ' …');
const items = src.prepare(`
  SELECT id, title, title_alt, prompt, author, source_url, published_at, model
    FROM item
   WHERE collection = 'prompts' AND deleted_at IS NULL
   ORDER BY id
`).all();
const order = items.map((i) => i.id);
const index = new Map(order.map((id, i) => [id, i]));

const assetsByItem = items.map(() => []);
for (const row of src.prepare(`
  SELECT ia.item_id AS itemId, a.path, a.bytes, a.width, a.height, a.mime
    FROM item_asset ia JOIN asset a ON a.id = ia.asset_id
   ORDER BY ia.item_id, ia.ordinal
`).all()) {
  const i = index.get(row.itemId);
  if (i !== undefined) assetsByItem[i].push(row);
}
const thumbByPath = new Map();
for (const row of src.prepare("SELECT a.path AS assetPath, d.path AS thumbPath FROM derivative d JOIN asset a ON a.id = d.asset_id WHERE d.kind = 'thumb'").all()) {
  thumbByPath.set(row.assetPath, row.thumbPath);
}
const tagsByItem = items.map(() => []);
for (const row of src.prepare(`
  SELECT it.item_id AS itemId, t.ns AS ns, COALESCE(NULLIF(t.name_zh, ''), t.name) AS label
    FROM item_tag it JOIN tag t ON t.id = it.tag_id
   WHERE t.ns IN ('模型', '分类')
`).all()) {
  const i = index.get(row.itemId);
  if (i !== undefined && row.label) tagsByItem[i].push(row.label);
}

const existingIds = new Set();
const existingSources = new Set();
for (const row of db.prepare("SELECT origin, source FROM assets WHERE collection = ? OR origin LIKE '%\"gallery\"%'").all(COLLECTION)) {
  try {
    const origin = JSON.parse(row.origin || '{}');
    if (origin.system === 'gallery' && origin.id) existingIds.add(origin.id);
  } catch {}
  if (row.source) existingSources.add(row.source);
}

ensureCollection(db, COLLECTION);

const report = { scanned: items.length, added: 0, skippedDup: 0, missingImages: 0, frames: 0, images: 0, tagged: 0 };
const batchId = 'prompts-' + localIso().slice(0, 10);
let pending = [];

function flush() {
  if (!pending.length) return;
  if (!DRY) {
    transaction(db, () => {
      for (const row of pending) insertAsset(db, row);
    });
  }
  pending = [];
}

for (let i = 0; i < items.length; i += 1) {
  const item = items[i];
  const frames = assetsByItem[i];
  if (existingIds.has(item.id) || (item.source_url && existingSources.has(item.source_url))) {
    report.skippedDup += 1;
    continue;
  }
  const files = [];
  const thumbs = [];
  let missing = 0;
  for (const frame of frames) {
    const exists = fs.existsSync(path.join(galleryRoot, frame.path));
    if (!exists) missing += 1;
    files.push(frame.path);
    thumbs.push(thumbByPath.get(frame.path) || null);
  }
  if (!frames.length || missing === frames.length) report.missingImages += 1;
  const first = frames[0] || {};
  const tags = [...new Set(tagsByItem[i])].slice(0, 40);
  if (tags.length) report.tagged += 1;

  pending.push({
    id: nextId(db),
    title: String(item.title || '(未命名)').slice(0, 200),
    type: 'image',
    collection: COLLECTION,
    tags,
    ext: MIME_EXT[first.mime] || 'JPG',
    dims: first.width && first.height ? first.width + ' × ' + first.height : '—',
    width: first.width || null,
    height: first.height || null,
    bytes: Number(first.bytes) || 0,
    createdAt: isoOf(item.published_at),
    updatedAt: isoOf(item.published_at),
    lastUsed: null,
    shotAt: null,
    author: item.author || '',
    uses: 0,
    favorite: false,
    status: 'ready',
    version: 'v1',
    pages: null,
    duration: null,
    desc: String(item.title_alt || '').slice(0, 500),
    source: item.source_url || '来源不明',
    prompt: item.prompt || null,
    credit: item.author ? item.author + ' · 提示词生图集' : '提示词生图集',
    license: 'CC BY 4.0',
    art: null,
    frames: frames.map((_, n) => n),
    src: null,
    colour: null,
    thumb: thumbs[0] ? 'ready' : 'none',
    origin: { system: 'gallery', id: item.id, path: galleryRoot, files, thumbs, missing: missing > 0 },
    importBatch: batchId,
    dirty: [],
    deletedAt: null,
    schemaVersion: 1
  });
  report.added += 1;
  report.frames += frames.length;
  report.images += frames.length;

  if (pending.length >= 500) flush();
}
flush();
src.close();
db.close();

console.log(JSON.stringify(report, null, 2));
console.log(DRY ? '（--dry-run 未写入；上面是将会导入的数量）' : '导入完成：' + report.added + ' 条素材，' + report.frames + ' 张图');
