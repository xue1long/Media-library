// 单一写入口：只有本模块与它导出的函数会碰 SQLite。
// 权威源是 assets 行的元数据；thumbs/ 与 colour 都是可重建的派生值（管理架构 I5）。
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export const SCHEMA_VERSION = 1;

/** 时间统一用本地时间字符串（'YYYY-MM-DDTHH:mm:ss'）：前端按本地时间解析，不用 UTC。 */
export function localIso(date = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return date.getFullYear() + '-' + p(date.getMonth() + 1) + '-' + p(date.getDate()) +
    'T' + p(date.getHours()) + ':' + p(date.getMinutes()) + ':' + p(date.getSeconds());
}

// 派生字段（系统写、人不可改，I7）与人工字段（PATCH 白名单）分开列。
export const DERIVED_FIELDS = [
  'id', 'type', 'ext', 'dims', 'width', 'height', 'bytes', 'colour',
  'thumb', 'createdAt', 'updatedAt', 'shotAt', 'publishedAt', 'art', 'frames', 'src',
  'origin', 'importBatch', 'deletedAt', 'schemaVersion'
];
export const HUMAN_FIELDS = [
  'title', 'collection', 'tags', 'desc', 'source', 'status', 'version',
  'author', 'uses', 'lastUsed', 'favorite', 'rating', 'pages', 'duration', 'prompt', 'body'
];

const JSON_FIELDS = new Set(['tags', 'frames', 'origin', 'dirty']);
const BOOL_FIELDS = new Set(['favorite']);

const SCHEMA = `
CREATE TABLE IF NOT EXISTS assets (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  type TEXT NOT NULL,
  collection TEXT NOT NULL DEFAULT '',
  tags TEXT NOT NULL DEFAULT '[]',
  ext TEXT NOT NULL DEFAULT '',
  dims TEXT NOT NULL DEFAULT '',
  width INTEGER,
  height INTEGER,
  bytes INTEGER NOT NULL DEFAULT 0,
  createdAt TEXT NOT NULL DEFAULT '',
  updatedAt TEXT NOT NULL DEFAULT '',
  lastUsed TEXT,
  shotAt TEXT,
  author TEXT NOT NULL DEFAULT '',
  uses INTEGER NOT NULL DEFAULT 0,
  favorite INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'ready',
  version TEXT NOT NULL DEFAULT 'v1',
  pages INTEGER,
  duration TEXT,
  desc TEXT NOT NULL DEFAULT '',
  source TEXT NOT NULL DEFAULT '来源不明',
  prompt TEXT,
  credit TEXT,
  license TEXT,
  body TEXT,
  art INTEGER,
  frames TEXT NOT NULL DEFAULT '[]',
  src TEXT,
  colour TEXT,
  thumb TEXT NOT NULL DEFAULT 'none',
  origin TEXT NOT NULL DEFAULT '{}',
  importBatch TEXT,
  dirty TEXT NOT NULL DEFAULT '[]',
  deletedAt TEXT,
  schemaVersion INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS scan_state (eagleId TEXT PRIMARY KEY, lastModified INTEGER);
CREATE TABLE IF NOT EXISTS collections (
  name TEXT PRIMARY KEY,
  sort INTEGER NOT NULL DEFAULT 0,
  eagleFolder TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_collections_eagle ON collections(eagleFolder) WHERE eagleFolder IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_assets_collection ON assets(collection);
CREATE INDEX IF NOT EXISTS idx_assets_updated ON assets(updatedAt);
`;

export function openDb(libraryDir) {
  fs.mkdirSync(path.join(libraryDir, 'thumbs'), { recursive: true });
  fs.mkdirSync(path.join(libraryDir, 'uploads'), { recursive: true });
  const db = new DatabaseSync(path.join(libraryDir, 'atlas.sqlite'));
  db.exec('PRAGMA journal_mode = WAL');
  db.exec('PRAGMA busy_timeout = 5000');
  db.exec(SCHEMA);
  ensureColumns(db);
  ensureCollectionsFromAssets(db);
  if (metaGet(db, 'schemaVersion') === null) metaSet(db, 'schemaVersion', String(SCHEMA_VERSION));
  return db;
}

/** 字段只增不删（管理架构 10.3）：老库补列，不重建表。 */
function ensureColumns(db) {
  const have = new Set(db.prepare('PRAGMA table_info(assets)').all().map((r) => r.name));
  for (const [name, type] of [['prompt', 'TEXT'], ['credit', 'TEXT'], ['license', 'TEXT'], ['body', 'TEXT'], ['bodyClean', 'TEXT'], ['publishedAt', 'TEXT'], ['rating', 'INTEGER NOT NULL DEFAULT 0']]) {
    if (!have.has(name)) db.exec(`ALTER TABLE assets ADD COLUMN ${name} ${type}`);
  }
}

export function metaGet(db, key) {  const row = db.prepare('SELECT value FROM meta WHERE key = ?').get(key);
  return row ? row.value : null;
}

export function metaSet(db, key, value) {
  db.prepare('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
    .run(key, value);
}

function encode(field, value) {
  if (JSON_FIELDS.has(field)) {
    if (value === null || value === undefined) return field === 'origin' ? '{}' : '[]';
    return JSON.stringify(value);
  }
  if (BOOL_FIELDS.has(field)) return value ? 1 : 0;
  if (value === undefined || value === null) return null;
  if (typeof value === 'boolean') return value ? 1 : 0;
  return value;
}

function decode(row) {
  if (!row) return null;
  const out = {};
  for (const key of Object.keys(row)) {
    const value = row[key];
    if (JSON_FIELDS.has(key)) {
      try { out[key] = JSON.parse(value); } catch { out[key] = key === 'origin' ? {} : []; }
    } else if (BOOL_FIELDS.has(key)) {
      out[key] = !!value;
    } else {
      out[key] = value;
    }
  }
  return out;
}

/** 对外的素材对象：不暴露内部 dirty 标记。 */
export function publicAsset(asset) {
  if (!asset) return null;
  const out = { ...asset };
  delete out.dirty;
  return out;
}

export function getAsset(db, id) {
  return decode(db.prepare('SELECT * FROM assets WHERE id = ?').get(id));
}

export function listAssets(db, { includeDeleted = false } = {}) {
  const sql = includeDeleted
    ? 'SELECT * FROM assets ORDER BY updatedAt DESC'
    : 'SELECT * FROM assets WHERE deletedAt IS NULL ORDER BY updatedAt DESC';
  return db.prepare(sql).all().map(decode);
}

export function listTrash(db) {
  return db.prepare('SELECT * FROM assets WHERE deletedAt IS NOT NULL ORDER BY deletedAt DESC').all().map(decode);
}

export function insertAsset(db, asset) {
  const fields = Object.keys(asset);
  const sql = `INSERT INTO assets (${fields.join(', ')}) VALUES (${fields.map(() => '?').join(', ')})`;
  db.prepare(sql).run(...fields.map((f) => encode(f, asset[f])));
  return getAsset(db, asset.id);
}

export function rowExists(db, id) {
  return !!db.prepare('SELECT 1 FROM assets WHERE id = ?').get(id);
}

/**
 * 写一条素材的人工字段或派生字段。
 * patch 里出现的字段若在 humanFields 列表中，就记进 dirty，之后重扫不再覆盖它。
 */
export function writeAsset(db, id, patch, { humanFields = [] } = {}) {
  const row = db.prepare('SELECT * FROM assets WHERE id = ?').get(id);
  if (!row) return null;
  const current = decode(row);
  const dirty = new Set(current.dirty || []);
  const fields = [];
  const values = [];
  for (const [key, value] of Object.entries(patch)) {
    if (key === 'id' || key === 'dirty') continue;
    fields.push(`${key} = ?`);
    values.push(encode(key, value));
    if (humanFields.includes(key)) dirty.add(key);
  }
  if (!fields.length) return current;
  fields.push('dirty = ?');
  values.push(JSON.stringify([...dirty]));
  values.push(id);
  db.prepare(`UPDATE assets SET ${fields.join(', ')} WHERE id = ?`).run(...values);
  return getAsset(db, id);
}

/** 扫描专用：不记 dirty，只写传来的字段。 */
export function scanWrite(db, id, patch) {
  return writeAsset(db, id, patch, { humanFields: [] });
}

export function trashAsset(db, id, at = new Date().toISOString().slice(0, 19)) {
  return writeAsset(db, id, { deletedAt: at });
}

export function restoreAsset(db, id) {
  return writeAsset(db, id, { deletedAt: null });
}

export function purgeAsset(db, id) {
  db.prepare('DELETE FROM assets WHERE id = ?').run(id);
}

export function nextId(db) {
  let last = Number(metaGet(db, 'lastId') || 0);
  if (!last) {
    const row = db.prepare("SELECT MAX(CAST(SUBSTR(id, 4) AS INTEGER)) AS n FROM assets WHERE id LIKE 'AW-%'").get();
    last = row && row.n ? Number(row.n) : 0;
  }
  last += 1;
  metaSet(db, 'lastId', String(last));
  return 'AW-' + String(last).padStart(4, '0');
}

export function collectionSummary(db) {
  const rows = db.prepare(
    `SELECT c.name AS name, c.sort AS sort, COUNT(a.id) AS count
       FROM collections c
       LEFT JOIN assets a ON a.collection = c.name AND a.deletedAt IS NULL
      GROUP BY c.name, c.sort
      ORDER BY c.sort, c.name`
  ).all();
  return rows.map((r) => ({ name: r.name, sort: Number(r.sort), count: Number(r.count) }));
}

/** 与内置范围同名的集合会串味（state.collection 与 scope 共用字符串语汇）。 */
export const RESERVED_COLLECTION_NAMES = ['未分类', '全部', '回收站', '最近使用', '收藏', '未打标签'];

export function validateCollectionName(raw) {
  const name = String(raw == null ? '' : raw).trim();
  if (!name) return { error: '集合名不能为空' };
  if (name.length > 40) return { error: '集合名请控制在 40 字以内' };
  if (RESERVED_COLLECTION_NAMES.includes(name)) return { error: '「' + name + '」是内置范围名，不能用作集合名' };
  return { name };
}

export function collectionExists(db, name) {
  return !!db.prepare('SELECT 1 FROM collections WHERE name = ?').get(name);
}

function nextSort(db) {
  const row = db.prepare('SELECT COALESCE(MAX(sort), 0) AS m FROM collections').get();
  return Number(row.m) + 10;
}

export function createCollection(db, name) {
  db.prepare('INSERT INTO collections (name, sort, eagleFolder) VALUES (?, ?, NULL)').run(name, nextSort(db));
  return { name };
}

/** 重命名 = 改表名 + 全库改素材归属，同一事务（否则出现指向不存在集合的素材）。 */
export function renameCollection(db, oldName, newName) {
  if (!collectionExists(db, oldName)) return false;
  transaction(db, () => {
    db.prepare('UPDATE collections SET name = ? WHERE name = ?').run(newName, oldName);
    db.prepare('UPDATE assets SET collection = ? WHERE collection = ?').run(newName, oldName);
  });
  return true;
}

/** 删除集合：素材回到未分类（不删素材），返回被改归属的素材数。 */
export function deleteCollection(db, name) {
  if (!collectionExists(db, name)) return -1;
  let moved = 0;
  transaction(db, () => {
    const result = db.prepare("UPDATE assets SET collection = '' WHERE collection = ?").run(name);
    moved = Number(result.changes || 0);
    db.prepare('DELETE FROM collections WHERE name = ?').run(name);
  });
  return moved;
}

export function reorderCollections(db, names) {
  transaction(db, () => {
    names.forEach((name, index) => {
      db.prepare('UPDATE collections SET sort = ? WHERE name = ?').run((index + 1) * 10, name);
    });
  });
}

/** 扫描用：按 Eagle 文件夹 id 找集合（改名后依然命中），没有就建。 */
export function ensureCollection(db, rawName, eagleFolder = null) {
  if (eagleFolder) {
    const byFolder = db.prepare('SELECT name FROM collections WHERE eagleFolder = ?').get(eagleFolder);
    if (byFolder) return byFolder.name;
  }
  const name = String(rawName || '未命名文件夹').trim().slice(0, 40) || '未命名文件夹';
  if (collectionExists(db, name)) {
    if (eagleFolder) db.prepare('UPDATE collections SET eagleFolder = ? WHERE name = ? AND eagleFolder IS NULL').run(eagleFolder, name);
    return name;
  }
  createCollection(db, name);
  if (eagleFolder) db.prepare('UPDATE collections SET eagleFolder = ? WHERE name = ?').run(eagleFolder, name);
  return name;
}

/** 保证「素材用到的集合名」在集合表里都有行（旧库/导入后的修复通道）。 */
export function ensureCollectionsFromAssets(db) {
  const names = db.prepare("SELECT DISTINCT collection AS name FROM assets WHERE collection <> ''").all().map((r) => r.name);
  let added = 0;
  for (const name of names) {
    if (collectionExists(db, name)) continue;
    createCollection(db, name);
    added += 1;
  }
  return added;
}

export function counts(db) {
  const total = Number(db.prepare('SELECT COUNT(*) AS n FROM assets WHERE deletedAt IS NULL').get().n);
  const trash = Number(db.prepare('SELECT COUNT(*) AS n FROM assets WHERE deletedAt IS NOT NULL').get().n);
  return { total, trash };
}

export function transaction(db, fn) {
  db.exec('BEGIN');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}
