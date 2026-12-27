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

// 库目录按 db 句柄记：origin.path 落库时存相对库目录的路径，读时拼回绝对。
// 这样库搬到别的盘、别的机器（同一份 OneDrive 目录）都不会失效；库外的路径（Eagle、旧仓库）原样保留。
const LIB_DIR = new WeakMap();
const libOf = (db) => LIB_DIR.get(db) || '';

/** 绝对 → 相对（只处理落在库内的路径）。 */
export function toStoredPath(p, libraryDir) {
  if (!p || !libraryDir || !path.isAbsolute(p)) return p;
  const rel = path.relative(libraryDir, p);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return p;
  return rel.split(path.sep).join('/');
}

/** 相对 → 绝对（绝对路径原样返回，兼容老库和库外路径）。 */
export function toRuntimePath(p, libraryDir) {
  if (!p || !libraryDir || path.isAbsolute(p)) return p;
  return path.join(libraryDir, p.split('/').join(path.sep));
}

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
  promptDecomposed TEXT,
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
-- 来源监控：盯一个外部来源，按间隔巡检、把新条目导进来。
-- kind 区分两种来源容器：space = UP 主空间（B站），album = 收藏夹（B站/小红书/抖音）。
-- watermark 只用于展示「上次巡检看到的最新条目时间」，判增靠库里有不有这个 origin.id。
CREATE TABLE IF NOT EXISTS watch_targets (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  platform TEXT NOT NULL DEFAULT 'bilibili',
  kind TEXT NOT NULL DEFAULT 'space',
  sourceId TEXT NOT NULL,
  name TEXT NOT NULL DEFAULT '',
  collection TEXT NOT NULL DEFAULT '视频转录',
  tags TEXT NOT NULL DEFAULT '[]',
  intervalHours INTEGER NOT NULL DEFAULT 12,
  subtitles INTEGER NOT NULL DEFAULT 1,
  detailLimit INTEGER NOT NULL DEFAULT 50,
  enabled INTEGER NOT NULL DEFAULT 1,
  watermark TEXT,
  nextRunAt TEXT,
  lastRunAt TEXT,
  lastStatus TEXT NOT NULL DEFAULT 'idle',
  lastError TEXT,
  lastImported INTEGER NOT NULL DEFAULT 0,
  createdAt TEXT NOT NULL DEFAULT ''
);
-- 同一平台的 mid 和 fid 都是数字，只按 (platform, sourceId) 唯一会把「空间」和「收藏夹」判成重复。
CREATE UNIQUE INDEX IF NOT EXISTS idx_watch_unique ON watch_targets(platform, kind, sourceId);
CREATE TABLE IF NOT EXISTS collections (
  name TEXT PRIMARY KEY,
  sort INTEGER NOT NULL DEFAULT 0,
  eagleFolder TEXT,
  tidySkill TEXT,
  decomposeSkill TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_collections_eagle ON collections(eagleFolder) WHERE eagleFolder IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_assets_collection ON assets(collection);
CREATE INDEX IF NOT EXISTS idx_assets_updated ON assets(updatedAt);
`;

export function openDb(libraryDir) {
  fs.mkdirSync(path.join(libraryDir, 'thumbs'), { recursive: true });
  fs.mkdirSync(path.join(libraryDir, 'uploads'), { recursive: true });
  const db = new DatabaseSync(path.join(libraryDir, 'atlas.sqlite'));
  LIB_DIR.set(db, path.resolve(libraryDir));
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
  const assetColumns = [['prompt', 'TEXT'], ['credit', 'TEXT'], ['license', 'TEXT'], ['body', 'TEXT'], ['bodyClean', 'TEXT'], ['publishedAt', 'TEXT'], ['rating', 'INTEGER NOT NULL DEFAULT 0'], ['promptDecomposed', 'TEXT']];
  for (const [name, type] of assetColumns) {
    if (!have.has(name)) db.exec(`ALTER TABLE assets ADD COLUMN ${name} ${type}`);
  }
  // 监控表的补列同理：只增不删。
  const watchHave = new Set(db.prepare('PRAGMA table_info(watch_targets)').all().map((r) => r.name));
  if (!watchHave.has('progress')) db.exec('ALTER TABLE watch_targets ADD COLUMN progress TEXT');
  if (!watchHave.has('kind')) db.exec("ALTER TABLE watch_targets ADD COLUMN kind TEXT NOT NULL DEFAULT 'space'");
  if (!watchHave.has('detailLimit')) db.exec('ALTER TABLE watch_targets ADD COLUMN detailLimit INTEGER NOT NULL DEFAULT 50');
  ensureWatchIndex(db);
  // 集合的技能绑定：走列而不是磁盘清单，集合改名/删除时自动跟随。两类技能各一列。
  const collHave = new Set(db.prepare('PRAGMA table_info(collections)').all().map((r) => r.name));
  if (!collHave.has('tidySkill')) db.exec('ALTER TABLE collections ADD COLUMN tidySkill TEXT');
  if (!collHave.has('decomposeSkill')) db.exec('ALTER TABLE collections ADD COLUMN decomposeSkill TEXT');
}

/** 老库的 idx_watch_unique 只按 (platform, sourceId)：同平台的「空间」和「收藏夹」会撞键，得按列重建。 */
function ensureWatchIndex(db) {
  const cols = db.prepare("PRAGMA index_info('idx_watch_unique')").all().map((r) => r.name).join(',');
  if (cols === 'platform,kind,sourceId') return;
  db.exec('DROP INDEX IF EXISTS idx_watch_unique');
  db.exec('CREATE UNIQUE INDEX idx_watch_unique ON watch_targets(platform, kind, sourceId)');
}

export function metaGet(db, key) {  const row = db.prepare('SELECT value FROM meta WHERE key = ?').get(key);
  return row ? row.value : null;
}
export function metaSet(db, key, value) {
  db.prepare('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
    .run(key, value);
}

function encode(field, value, libraryDir = '') {
  if (JSON_FIELDS.has(field)) {
    if (value === null || value === undefined) return field === 'origin' ? '{}' : '[]';
    if (field === 'origin' && typeof value === 'object' && value.path) {
      return JSON.stringify({ ...value, path: toStoredPath(value.path, libraryDir) });
    }
    return JSON.stringify(value);
  }
  if (BOOL_FIELDS.has(field)) return value ? 1 : 0;
  if (value === undefined || value === null) return null;
  if (typeof value === 'boolean') return value ? 1 : 0;
  return value;
}

function decode(db, row) {
  if (!row) return null;
  const out = {};
  for (const key of Object.keys(row)) {
    const value = row[key];
    if (JSON_FIELDS.has(key)) {
      try { out[key] = JSON.parse(value); } catch { out[key] = key === 'origin' ? {} : []; }
      if (key === 'origin' && out.origin && out.origin.path) {
        out.origin = { ...out.origin, path: toRuntimePath(out.origin.path, libOf(db)) };
      }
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
  return decode(db, db.prepare('SELECT * FROM assets WHERE id = ?').get(id));
}

export function listAssets(db, { includeDeleted = false } = {}) {
  const sql = includeDeleted
    ? 'SELECT * FROM assets ORDER BY updatedAt DESC'
    : 'SELECT * FROM assets WHERE deletedAt IS NULL ORDER BY updatedAt DESC';
  return db.prepare(sql).all().map((row) => decode(db, row));
}

export function listTrash(db) {
  return db.prepare('SELECT * FROM assets WHERE deletedAt IS NOT NULL ORDER BY deletedAt DESC').all().map((row) => decode(db, row));
}

export function insertAsset(db, asset) {
  const fields = Object.keys(asset);
  const sql = `INSERT INTO assets (${fields.join(', ')}) VALUES (${fields.map(() => '?').join(', ')})`;
  const libraryDir = libOf(db);
  db.prepare(sql).run(...fields.map((f) => encode(f, asset[f], libraryDir)));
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
  const current = decode(db, row);
  const dirty = new Set(current.dirty || []);
  const fields = [];
  const values = [];
  const libraryDir = libOf(db);
  for (const [key, value] of Object.entries(patch)) {
    if (key === 'id' || key === 'dirty') continue;
    fields.push(`${key} = ?`);
    values.push(encode(key, value, libraryDir));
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

/** 索引里最大的 AW 编号。编号的真源在库根 metadata.json（assetdir.nextId），这里只给它兜底。 */
export function maxAssetNumber(db) {
  const row = db.prepare("SELECT MAX(CAST(SUBSTR(id, 4) AS INTEGER)) AS n FROM assets WHERE id LIKE 'AW-%'").get();
  return row && row.n ? Number(row.n) : 0;
}

export function nextId(db) {
  // 编号真源在库根 metadata.json（assetdir.nextId）；这里每次都和索引里的最大号取较大者，绝不倒退。
  const last = Math.max(Number(metaGet(db, 'lastId') || 0), maxAssetNumber(db)) + 1;
  metaSet(db, 'lastId', String(last));
  return 'AW-' + String(last).padStart(4, '0');
}

export function collectionSummary(db) {
  const rows = db.prepare(
    `SELECT c.name AS name, c.sort AS sort, c.tidySkill AS tidySkill, c.decomposeSkill AS decomposeSkill, COUNT(a.id) AS count
       FROM collections c
       LEFT JOIN assets a ON a.collection = c.name AND a.deletedAt IS NULL
      GROUP BY c.name, c.sort, c.tidySkill, c.decomposeSkill
      ORDER BY c.sort, c.name`
  ).all();
  return rows.map((r) => ({
    name: r.name,
    sort: Number(r.sort),
    count: Number(r.count),
    tidySkill: String(r.tidySkill || ''),
    decomposeSkill: String(r.decomposeSkill || '')
  }));
}

/** 技能绑定的两列。列名只从这里来，拼进 SQL 的永远是白名单里的常量。 */
const SKILL_COLUMNS = { tidy: 'tidySkill', decompose: 'decomposeSkill' };

/** 集合绑定的技能 id（kind: tidy / decompose）；空集合名（未分类）或没绑都返回 ''。 */
export function collectionSkill(db, name, kind = 'tidy') {
  const column = SKILL_COLUMNS[kind];
  if (!column) throw new Error('未知的技能类别：' + kind);
  if (!name) return '';
  const row = db.prepare(`SELECT ${column} AS skill FROM collections WHERE name = ?`).get(name);
  return row ? String(row.skill || '') : '';
}

/** 绑定/解绑（'' = 解绑）。集合不存在返回 false。 */
export function setCollectionSkill(db, name, kind, skill) {
  const column = SKILL_COLUMNS[kind];
  if (!column) throw new Error('未知的技能类别：' + kind);
  const info = db.prepare(`UPDATE collections SET ${column} = ? WHERE name = ?`).run(String(skill || ''), name);
  return Number(info.changes || 0) > 0;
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

/**
 * 索引里的集合按库根 metadata.json 对齐（重建索引用）。
 * 只增改不删：集合的删除是人的动作，重建不该替人做决定。
 */
export function upsertCollection(db, { name, sort = 0, tidySkill = '', decomposeSkill = '' } = {}) {
  db.prepare(
    `INSERT INTO collections (name, sort, tidySkill, decomposeSkill) VALUES (?, ?, ?, ?)
     ON CONFLICT(name) DO UPDATE SET sort = excluded.sort, tidySkill = excluded.tidySkill, decomposeSkill = excluded.decomposeSkill`
  ).run(String(name), Number(sort) || 0, String(tidySkill || ''), String(decomposeSkill || ''));
}

/** 重命名 = 改表名 + 全库改素材归属，同一事务（否则出现指向不存在集合的素材）。 */
export function renameCollection(db, oldName, newName, syncFiles) {
  if (!collectionExists(db, oldName)) return false;
  transaction(db, () => {
    db.prepare('UPDATE collections SET name = ? WHERE name = ?').run(newName, oldName);
    db.prepare('UPDATE assets SET collection = ? WHERE collection = ?').run(newName, oldName);
    syncFiles?.();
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

/* ---------------- 来源监控 ---------------- */

const decodeWatch = (row) => row ? {
  ...row,
  kind: row.kind || 'space',
  tags: (() => { try { return JSON.parse(row.tags || '[]'); } catch { return []; } })(),
  subtitles: !!row.subtitles,
  enabled: !!row.enabled,
  detailLimit: Number(row.detailLimit) || 50,
  progress: (() => { try { return row.progress ? JSON.parse(row.progress) : null; } catch { return null; } })()
} : null;

export function listWatchTargets(db) {
  return db.prepare('SELECT * FROM watch_targets ORDER BY createdAt, id').all().map(decodeWatch);
}

export function getWatchTarget(db, id) {
  return decodeWatch(db.prepare('SELECT * FROM watch_targets WHERE id = ?').get(Number(id)));
}

export function addWatchTarget(db, { platform = 'bilibili', kind = 'space', sourceId, name = '', collection = '视频转录', tags = [], intervalHours = 12, subtitles = true, detailLimit = 50, now = new Date() } = {}) {
  const existing = db.prepare('SELECT * FROM watch_targets WHERE platform = ? AND kind = ? AND sourceId = ?').get(platform, kind, String(sourceId));
  if (existing) return { error: '这个来源已经在监控列表里了', target: decodeWatch(existing) };
  const createdAt = localIso(now);
  const nextRunAt = localIso(new Date(now.getTime()));
  db.prepare(
    `INSERT INTO watch_targets (platform, kind, sourceId, name, collection, tags, intervalHours, subtitles, detailLimit, enabled, nextRunAt, createdAt)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`
  ).run(platform, kind, String(sourceId), String(name || ''), String(collection || '视频转录'),
    JSON.stringify(tags || []), Number(intervalHours) || 12, subtitles ? 1 : 0, Math.max(0, Number(detailLimit) || 0), nextRunAt, createdAt);
  const row = db.prepare('SELECT * FROM watch_targets WHERE platform = ? AND kind = ? AND sourceId = ?').get(platform, kind, String(sourceId));
  return { target: decodeWatch(row) };
}

/** 只改传进来的列：enabled / intervalHours / collection / tags / subtitles / name / detailLimit。 */
export function updateWatchTarget(db, id, patch = {}) {
  const current = getWatchTarget(db, id);
  if (!current) return null;
  const allowed = ['name', 'collection', 'intervalHours', 'subtitles', 'enabled', 'tags', 'detailLimit'];
  const sets = [];
  const values = [];
  for (const key of allowed) {
    if (!(key in patch)) continue;
    let value = patch[key];
    if (key === 'tags') value = JSON.stringify(Array.isArray(value) ? value : []);
    else if (key === 'subtitles' || key === 'enabled') value = patch[key] ? 1 : 0;
    else if (key === 'intervalHours') value = Math.max(1, Number(value) || 12);
    else if (key === 'detailLimit') value = Math.max(0, Number(value) || 0);
    sets.push(key + ' = ?');
    values.push(value);
  }
  if (!sets.length) return current;
  values.push(Number(id));
  db.prepare(`UPDATE watch_targets SET ${sets.join(', ')} WHERE id = ?`).run(...values);
  return getWatchTarget(db, id);
}

/** 巡检途中写进度（页面靠它显示"37/93"）。 */
export function setWatchProgress(db, id, progress) {
  db.prepare('UPDATE watch_targets SET progress = ? WHERE id = ?').run(JSON.stringify(progress || null), Number(id));
}

/** 进程重启后把卡在 running 的对象复位：不然它永远等不到下一次。 */
export function resetStuckRuns(db) {
  const stuck = db.prepare("SELECT id FROM watch_targets WHERE lastStatus = 'running'").all();
  for (const row of stuck) {
    db.prepare("UPDATE watch_targets SET lastStatus = 'error', lastError = ?, progress = NULL, nextRunAt = ? WHERE id = ?")
      .run('上一次运行中途退出（服务重启），已复位', localIso(), row.id);
  }
  return stuck.length;
}

export function removeWatchTarget(db, id) {
  return Number(db.prepare('DELETE FROM watch_targets WHERE id = ?').run(Number(id)).changes) > 0;
}

/**
 * 每个监控对象的「已入库条数 / 有正文条数 / 有提示词条数」。这些都是现算的派生量，**不落库**。
 * 口径：按来源边界归堆——空间看 origin.up.mid，收藏夹看 origin.album.id，榜单看 origin.system；
 * 排除回收站。「有正文」= body 非空，「有提示词」= prompt 非空（榜单的素材只有提示词，没有正文）。
 */
export function watchStats(db, targets) {
  const rows = db.prepare(`
    SELECT json_extract(origin, '$.platform') AS platform,
           json_extract(origin, '$.up.mid') AS mid,
           json_extract(origin, '$.album.id') AS albumId,
           json_extract(origin, '$.system') AS system,
           (CASE WHEN body IS NOT NULL AND TRIM(body) <> '' THEN 1 ELSE 0 END) AS hasBody,
           (CASE WHEN prompt IS NOT NULL AND TRIM(prompt) <> '' THEN 1 ELSE 0 END) AS hasPrompt
      FROM assets
     WHERE deletedAt IS NULL AND json_valid(origin)
  `).all();
  const byMid = new Map();
  const byAlbum = new Map();
  const bySystem = new Map();
  const bump = (map, key, row) => {
    const cell = map.get(key) || { assets: 0, withBody: 0, withPrompt: 0 };
    cell.assets += 1;
    cell.withBody += row.hasBody;
    cell.withPrompt += row.hasPrompt;
    map.set(key, cell);
  };
  for (const row of rows) {
    const platform = String(row.platform || '');
    if (row.mid !== null && row.mid !== '') bump(byMid, platform + '|' + String(row.mid), row);
    if (row.albumId !== null && row.albumId !== '') bump(byAlbum, platform + '|' + String(row.albumId), row);
    // 采集系统名（mj-explore / bili-fav …）本身就是来源边界，不带平台前缀。
    if (row.system !== null && row.system !== '') bump(bySystem, String(row.system), row);
  }
  const stats = new Map();
  for (const target of targets) {
    const map = target.kind === 'space' ? byMid : target.kind === 'album' ? byAlbum : bySystem;
    const key = target.kind === 'board' ? String(target.sourceId) : target.platform + '|' + String(target.sourceId);
    stats.set(target.id, map.get(key) || { assets: 0, withBody: 0, withPrompt: 0 });
  }
  return stats;
}

/**
 * 某个集合里出现过的某个平台的创作者：按 author 归堆（B站 有 origin.up.mid 的按 mid），现算不落库。
 * 三平台同一套口径；只有 B站 能加进监控（space 巡检只有 B站 实现，见 ADR 0024 / 0025）。
 * bvid 只对 B站 有意义：勾选时用它现场换 mid。
 */
export function uploaderStats(db, collection = '视频转录', platform = 'bilibili') {
  const rows = db.prepare(`
    SELECT author,
           CAST(json_extract(origin, '$.up.mid') AS TEXT) AS mid,
           json_extract(origin, '$.id') AS originId,
           publishedAt,
           (CASE WHEN body IS NOT NULL AND TRIM(body) <> '' THEN 1 ELSE 0 END) AS hasBody
      FROM assets
     WHERE deletedAt IS NULL AND collection = ? AND author <> '' AND json_valid(origin)
       AND json_extract(origin, '$.platform') = ?
     ORDER BY publishedAt DESC
  `).all(String(collection), String(platform));
  const map = new Map();
  // 同一个 UP 改过名会有两种 author 字符串：有 mid 的按 mid 归堆，没 mid 的按名字；
  // 名字已经知道对应哪个 mid 的，跟着那个 mid 一起算（现库里「大象学长_ / 大象放映室_」就是一例）。
  const midByName = new Map();
  for (const row of rows) if (row.mid) {
    const name = String(row.author);
    if (!midByName.has(name)) midByName.set(name, String(row.mid));
  }
  for (const row of rows) {
    const author = String(row.author);
    const mid = row.mid ? String(row.mid) : (midByName.get(author) || '');
    const key = mid ? 'mid:' + mid : 'name:' + author;
    const cell = map.get(key) || { author, mid, bvid: '', assets: 0, withBody: 0, first: '', last: '' };
    cell.assets += 1;
    cell.withBody += row.hasBody;
    if (platform === 'bilibili' && !cell.bvid && row.originId) cell.bvid = String(row.originId).replace(/^bilibili:/, '');
    const at = String(row.publishedAt || '');
    if (at) {
      if (!cell.last || at > cell.last) cell.last = at;
      if (!cell.first || at < cell.first) cell.first = at;
    }
    map.set(key, cell);
  }
  return [...map.values()].sort((a, b) => b.assets - a.assets || String(b.last).localeCompare(String(a.last)));
}

/**
 * 一个监控对象的「来源素材」id 列表。
 * 边界口径与 watchStats 完全一致（空间看 up.mid、收藏夹看 album.id、榜单看 system，排除回收站）——
 * 卡片上的「已入库 N 条」和点开看到的行数必须是同一个数，watch.test.mjs 里有对拍测试。
 * json_extract 可能给出数字，统一 CAST 成 TEXT 再比。
 */
export function watchSourceIds(db, target) {
  const platform = String(target.platform);
  const sourceId = String(target.sourceId);
  const where = target.kind === 'space'
    ? "json_extract(origin, '$.platform') = ? AND CAST(json_extract(origin, '$.up.mid') AS TEXT) = ?"
    : target.kind === 'album'
      ? "json_extract(origin, '$.platform') = ? AND CAST(json_extract(origin, '$.album.id') AS TEXT) = ?"
      : "CAST(json_extract(origin, '$.system') AS TEXT) = ?";
  const params = target.kind === 'board' ? [sourceId] : [platform, sourceId];
  return db.prepare(`SELECT id FROM assets WHERE deletedAt IS NULL AND json_valid(origin) AND ${where}`)
    .all(...params).map((row) => row.id);
}

/**
 * 记录一次巡检结果。status: running|ok|error|blocked；
 * watermark 只在拿到更新的发布时间时前进（不许倒退）。
 */
export function markWatchRun(db, id, { status, at = localIso(), error = null, imported = 0, watermark = null, nextRunAt = null } = {}) {
  const current = getWatchTarget(db, id);
  if (!current) return null;
  const sets = ['lastStatus = ?', 'lastError = ?', 'lastImported = ?'];
  if (status !== 'running') sets.push('progress = NULL');
  const values = [status, error, Number(imported) || 0];
  if (status !== 'running') { sets.push('lastRunAt = ?'); values.push(at); }
  if (nextRunAt !== null) { sets.push('nextRunAt = ?'); values.push(nextRunAt); }
  if (watermark && (!current.watermark || watermark > current.watermark)) { sets.push('watermark = ?'); values.push(watermark); }
  values.push(Number(id));
  db.prepare(`UPDATE watch_targets SET ${sets.join(', ')} WHERE id = ?`).run(...values);
  return getWatchTarget(db, id);
}
