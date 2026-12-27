// 一条素材 = 一个目录：items/<ID>/ 是这条素材的权威记录（管理架构 4.1A / ADR 0028）。
// 本模块只管目录里的文件，不认识 sqlite——索引是它的下游，删了能重建。
import fs from 'node:fs';
import path from 'node:path';

export const ITEMS = 'items';
export const INCOMING = '.incoming';
export const TRASH = '.trash';
export const META_FILE = 'metadata.json';
export const LIBRARY_META = 'metadata.json';

/** 长文本字段 → 文件名。值为空串/null 表示把这个文件删掉。 */
export const TEXT_FILES = {
  body: 'body.md',
  bodyClean: 'body.clean.md',
  prompt: 'prompt.md',
  promptDecomposed: 'prompt.decomposed.md',
  desc: 'desc.md'
};

const isDir = (p) => { try { return fs.statSync(p).isDirectory(); } catch { return false; } };
const exists = (p) => { try { fs.statSync(p); return true; } catch { return false; } };

export function itemDir(libraryDir, id) { return path.join(libraryDir, ITEMS, id); }
export function stageDirPath(libraryDir, id) { return path.join(libraryDir, INCOMING, id); }
export function trashDirPath(libraryDir, id) { return path.join(libraryDir, TRASH, id); }

/** 落库的 origin.path 形态：相对库目录，换盘/换机不失效。 */
export function itemRelDir(id) { return ITEMS + '/' + id; }

export function ensureLayout(libraryDir) {
  fs.mkdirSync(libraryDir, { recursive: true });
  for (const name of [ITEMS, INCOMING, TRASH]) fs.mkdirSync(path.join(libraryDir, name), { recursive: true });
  return libraryDir;
}

/** 临时文件 → fsync → 原子替换（管理架构 I9）。 */
function writeAtomic(file, data) {
  if (data === null) return fs.rmSync(file, { force: true });
  const tmp = file + '.' + process.pid + '.tmp';
  const fd = fs.openSync(tmp, 'w');
  try {
    try {
      fs.writeFileSync(fd, data);
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(tmp, file);
  } catch (err) {
    fs.rmSync(tmp, { force: true });
    throw err;
  }
}

/** 同步写入多份文件和索引。只回滚已成功替换的文件，保留原始字节及文件是否存在。 */
export function withFileRollback(update) {
  const changed = [];
  function write(file, data) {
    const previous = fs.existsSync(file) ? fs.readFileSync(file) : null;
    writeAtomic(file, data);
    changed.push({ file, previous });
  }
  try {
    return update(write);
  } catch (err) {
    const failures = [];
    for (const { file, previous } of changed.reverse()) {
      try { writeAtomic(file, previous); }
      catch (rollbackErr) { failures.push(rollbackErr.message); }
    }
    if (failures.length) throw new Error(err.message + '；文件恢复失败：' + failures.join('、'));
    throw err;
  }
}

function readJson(file, fallback = null) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}

function readText(file) {
  try { return fs.readFileSync(file, 'utf8'); } catch { return null; }
}

/** 目录里的条目元数据；没有这个文件返回 null（不抛：扫描要能跳过半成品）。 */
export function readMetaIn(dir) { return readJson(path.join(dir, META_FILE), null); }
export function readMeta(libraryDir, id) { return readMetaIn(itemDir(libraryDir, id)); }

/** 合并写回：认不出的键原样保留（"以后加字段不用改代码"靠这一条）。 */
export function writeMetaIn(dir, patch, write = writeAtomic) {
  if (!isDir(dir)) throw new Error('素材目录不存在：' + dir);
  const next = { ...(readMetaIn(dir) || {}) };
  for (const [key, value] of Object.entries(patch || {})) {
    if (value === undefined) continue;
    next[key] = value;
  }
  write(path.join(dir, META_FILE), JSON.stringify(next, null, 2) + '\n');
  return next;
}
export function writeMeta(libraryDir, id, patch) { return writeMetaIn(itemDir(libraryDir, id), patch); }

/** 只在文件确实存在时才读：每次 try/catch 一个 ENOENT 在几万条素材上是实打实的开销。 */
export function readTextsIn(dir, files = null) {
  const names = files || listFiles(dir);
  const out = {};
  for (const [field, name] of Object.entries(TEXT_FILES)) {
    if (!names.includes(name)) continue;
    const text = readText(path.join(dir, name));
    if (text !== null) out[field] = text;
  }
  return out;
}

/** 只写传进来的长文本字段；空串/null 删文件（空文件没有意义，还会让"有没有正文"判错）。 */
export function writeTextsIn(dir, fields = {}, write = writeAtomic) {
  if (!isDir(dir)) throw new Error('素材目录不存在：' + dir);
  const written = {};
  for (const [field, value] of Object.entries(fields)) {
    const name = TEXT_FILES[field];
    if (!name) continue;
    const file = path.join(dir, name);
    if (value === null || value === undefined || String(value).trim() === '') {
      write(file, null);
      written[field] = '';
    } else {
      write(file, String(value));
      written[field] = String(value);
    }
  }
  return written;
}
export function writeTexts(libraryDir, id, fields) { return writeTextsIn(itemDir(libraryDir, id), fields); }

/** 目录里的普通文件名（原图、缩略图、frames 都在里面，由调用方挑）。 */
export function listFiles(dir) {
  try {
    return fs.readdirSync(dir, { withFileTypes: true }).filter((d) => d.isFile()).map((d) => d.name);
  } catch { return []; }
}

export function readItemIn(dir) {
  const files = listFiles(dir);
  return { dir, meta: readMetaIn(dir), texts: readTextsIn(dir, files), files };
}
export function readItem(libraryDir, id) { return readItemIn(itemDir(libraryDir, id)); }

/** 库里所有素材的编号，按目录名排序。半成品目录在 .incoming/ 里，不算。 */
export function listItemIds(libraryDir) {
  const root = path.join(libraryDir, ITEMS);
  let entries = [];
  try { entries = fs.readdirSync(root, { withFileTypes: true }); } catch { return []; }
  return entries.filter((e) => e.isDirectory() && /^AW-\d+$/.test(e.name)).map((e) => e.name).sort();
}

/** 写入暂存：先在这里把整条素材写完，再 commit 成正式目录。 */
export function stage(libraryDir, id) {
  const dir = stageDirPath(libraryDir, id);
  if (isDir(itemDir(libraryDir, id))) throw new Error('素材已存在：' + id);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

/**
 * 目录 rename 的可靠版：OneDrive/杀毒软件会短暂占用刚写完的目录，Windows 上表现为 EPERM。
 * 这类锁是瞬时的，退避重试就过；别的错误照常抛。
 */
function renameWithRetry(from, to, attempts = 10) {
  for (let i = 0; i < attempts; i += 1) {
    try {
      fs.renameSync(from, to);
      return;
    } catch (err) {
      if (!['EPERM', 'EBUSY', 'EACCES', 'ENOTEMPTY'].includes(err.code) || i === attempts - 1) throw err;
      const wait = 30 * (i + 1);
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, wait);
    }
  }
}

/** 同一卷 rename 是原子的：目录出现 = 素材存在，崩溃只会留下 .incoming/ 残渣。 */
export function commit(libraryDir, id) {
  const from = stageDirPath(libraryDir, id);
  const to = itemDir(libraryDir, id);
  if (!isDir(from)) throw new Error('没有待提交的素材：' + id);
  if (exists(to)) throw new Error('素材已存在：' + id);
  fs.mkdirSync(path.dirname(to), { recursive: true });
  renameWithRetry(from, to);
  return to;
}

export function abort(libraryDir, id) {
  fs.rmSync(stageDirPath(libraryDir, id), { recursive: true, force: true });
}

/** 启动时清掉上次崩溃留下的残渣。 */
export function cleanIncoming(libraryDir) {
  const root = path.join(libraryDir, INCOMING);
  let removed = 0;
  try {
    for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      fs.rmSync(path.join(root, entry.name), { recursive: true, force: true });
      removed += 1;
    }
  } catch { /* 目录不存在就算了 */ }
  return removed;
}

export function moveToTrash(libraryDir, id) {
  const from = itemDir(libraryDir, id);
  if (!isDir(from)) return false;
  fs.rmSync(trashDirPath(libraryDir, id), { recursive: true, force: true });
  fs.mkdirSync(path.join(libraryDir, TRASH), { recursive: true });
  renameWithRetry(from, trashDirPath(libraryDir, id));
  return true;
}

/** 回收站里的编号（重建索引时要能把它们标成已删除）。 */
export function listTrashIds(libraryDir) {
  let entries = [];
  try { entries = fs.readdirSync(path.join(libraryDir, TRASH), { withFileTypes: true }); } catch { return []; }
  return entries.filter((e) => e.isDirectory() && /^AW-\d+$/.test(e.name)).map((e) => e.name).sort();
}

export function restoreFromTrash(libraryDir, id) {
  const from = trashDirPath(libraryDir, id);
  if (!isDir(from)) return false;
  fs.mkdirSync(path.join(libraryDir, ITEMS), { recursive: true });
  if (exists(itemDir(libraryDir, id))) throw new Error('库里已有同编号素材：' + id);
  renameWithRetry(from, itemDir(libraryDir, id));
  return true;
}

export function removeFromTrash(libraryDir, id) {
  const dir = trashDirPath(libraryDir, id);
  if (!isDir(dir)) return false;
  fs.rmSync(dir, { recursive: true, force: true });
  return true;
}

/**
 * 一条素材整目录写入：先把文件、长文本、metadata.json 全写进 .incoming/，再原子 commit。
 * files: [{ name, data } | { name, linkFrom } | { name, copyFrom }]；name 可含 frames/ 子路径。
 */
export function createItem(libraryDir, id, { meta = {}, texts = {}, files = [] } = {}) {
  const dir = stage(libraryDir, id);
  try {
    for (const file of files) {
      const dst = path.join(dir, file.name);
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      if (file.data) writeAtomic(dst, file.data);
      else if (file.linkFrom) {
        try { fs.linkSync(file.linkFrom, dst); } catch { fs.copyFileSync(file.linkFrom, dst); }
      } else if (file.copyFrom) {
        fs.copyFileSync(file.copyFrom, dst);
      }
    }
    if (Object.keys(texts).length) writeTextsIn(dir, texts);
    writeMetaIn(dir, meta);
    commit(libraryDir, id);
    return itemDir(libraryDir, id);
  } catch (err) {
    abort(libraryDir, id);
    throw err;
  }
}

/* ---------------- 库级元数据：集合树、counter、监控 ---------------- */

export function libraryMetaPath(libraryDir) { return path.join(libraryDir, LIBRARY_META); }

export function readLibraryMeta(libraryDir) {
  const meta = readJson(libraryMetaPath(libraryDir), {}) || {};
  return { schemaVersion: 1, lastId: 0, collections: [], watch: [], ...meta };
}

export function writeLibraryMeta(libraryDir, patch, write = writeAtomic) {
  const next = { ...readLibraryMeta(libraryDir) };
  for (const [key, value] of Object.entries(patch || {})) {
    if (value === undefined) continue;
    next[key] = value;
  }
  write(libraryMetaPath(libraryDir), JSON.stringify(next, null, 2) + '\n');
  return next;
}

export function maxItemId(libraryDir) {
  return listItemIds(libraryDir).reduce((max, id) => Math.max(max, Number(id.slice(3)) || 0), 0);
}

/**
 * 编号只增不减、删除不回收（ADR 0028）；文件里的 counter 和磁盘上最大编号取较大者自愈，
 * floor 给调用方补上"索引里还有但盘上已搬走"的号段。
 */
export function nextId(libraryDir, floor = 0) {
  const meta = readLibraryMeta(libraryDir);
  const last = Math.max(Number(meta.lastId) || 0, maxItemId(libraryDir), Number(floor) || 0) + 1;
  writeLibraryMeta(libraryDir, { lastId: last });
  return 'AW-' + String(last).padStart(4, '0');
}
