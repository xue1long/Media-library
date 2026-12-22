// 从磁盘重建索引：items/<ID>/ 是权威，atlas.sqlite 是它的下游（管理架构 I5 / ADR 0028）。
// 判据：删掉库里的 atlas.sqlite 之后跑一遍，素材、正文、标签、集合、编号都回到原样。
// CLI（tools/reindex.mjs）和 POST /api/reindex 都走这里，只有一份实现。
import fs from 'node:fs';
import path from 'node:path';
import { getAsset, insertAsset, scanWrite, localIso, upsertCollection, transaction } from './db.mjs';
import {
  cleanIncoming, listItemIds, listTrashIds, itemDir, trashDirPath,
  itemRelDir, readItemIn, writeTextsIn, readLibraryMeta, writeLibraryMeta, maxItemId, TEXT_FILES
} from './assetdir.mjs';
import { typeFromExt } from './mediatype.mjs';

const THUMB_RE = /^thumb(\.\d+)?\.webp$/;
const TEXT_NAMES = new Set(Object.values(TEXT_FILES));
const isOriginal = (name) => name !== 'metadata.json' && !THUMB_RE.test(name) && !TEXT_NAMES.has(name) && !name.endsWith('.tmp');

export function reindexLibrary(db, libraryDir, { dryRun = false } = {}) {
  const started = Date.now();
  const now = localIso();
  const cleaned = cleanIncoming(libraryDir);
  const libraryMeta = readLibraryMeta(libraryDir);
  const collections = Array.isArray(libraryMeta.collections) ? libraryMeta.collections : [];

  /**
   * 绝对路径 → 落库形态（库内用相对路径）。
   * 指向自身 items/<id> 的旧库绝对路径也规范成相对路径，避免搬家后从 metadata.json 读回旧路径。
   * 其它库外绝对路径（如 Eagle 库）原样保留（ADR 0027）。
   */
  function relInside(p, id) {
    if (!p || typeof p !== 'string' || !path.isAbsolute(p)) return p;
    const rel = path.relative(libraryDir, p);
    if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) return rel.split(path.sep).join('/');
    if (id) {
      const parts = p.split(/[\\/]+/).filter(Boolean);
      if (parts.length >= 2 && parts[parts.length - 1] === id && parts[parts.length - 2] === 'items') {
        return itemRelDir(id);
      }
    }
    return p;
  }

  /** 一条素材目录 → 一行索引记录。缺什么按"能从目录里推出来"的规则补，推不出就留空。 */
  function buildAsset(id, dir, deletedAt = null) {
    const { meta, texts, files } = readItemIn(dir);
    if (!meta) return null;
    const original = files.find(isOriginal) || null;
    const ext = String(meta.ext || (original ? path.extname(original).slice(1) : '')).toLowerCase();
    const type = meta.type || typeFromExt(ext);
    const width = Number.isFinite(Number(meta.width)) && meta.width !== null ? Number(meta.width) : null;
    const height = Number.isFinite(Number(meta.height)) && meta.height !== null ? Number(meta.height) : null;
    const bytes = Number(meta.bytes) || (original ? fs.statSync(path.join(dir, original)).size : 0);
    // 时间戳只能从磁盘取：每次扫描都 new Date() 会让"未变"永远判成"变了"。
    const fileTime = localIso((original ? fs.statSync(path.join(dir, original)) : fs.statSync(dir)).mtime);
    const base = original ? original.replace(/\.[^.]+$/, '') : id;

    // 正文这类长文本：文件优先；只在 metadata.json 里有的，顺手落成文件（文件才是它的家）。
    const textFields = {};
    for (const field of Object.keys(TEXT_FILES)) {
      if (texts[field] !== undefined) textFields[field] = texts[field];
      else if (typeof meta[field] === 'string' && meta[field].trim()) {
        textFields[field] = meta[field];
        if (!dryRun) writeTextsIn(dir, { [field]: meta[field] });
      }
    }

    const origin = meta.origin
      ? { ...meta.origin, path: relInside(meta.origin.path, id) }
      : { system: 'upload', id, path: itemRelDir(id), file: original, missing: false };

    // 缩略图状态：自生成的 thumb.webp、迁移带进来的 thumb-<原名>、老布局的 origin.thumbs 都算有图。
    const hasThumb = files.some((f) => THUMB_RE.test(f))
      || (Array.isArray(origin.thumbs) && origin.thumbs.length > 0)
      || Boolean(origin.thumb && files.includes(path.basename(origin.thumb)));

    return {
      id,
      title: String(meta.title || base || id),
      type,
      collection: String(meta.collection || ''),
      tags: Array.isArray(meta.tags) ? meta.tags : [],
      ext: ext.toUpperCase(),
      dims: meta.dims || (width && height ? width + ' × ' + height : type === 'doc' ? 'A4' : '—'),
      width,
      height,
      bytes,
      createdAt: meta.createdAt || fileTime,
      updatedAt: meta.updatedAt || meta.createdAt || fileTime,
      lastUsed: meta.lastUsed || null,
      shotAt: meta.shotAt || null,
      author: String(meta.author || ''),
      uses: Number(meta.uses) || 0,
      favorite: !!meta.favorite,
      status: meta.status || 'ready',
      version: meta.version || 'v1',
      pages: meta.pages ?? null,
      duration: meta.duration ?? null,
      desc: textFields.desc ?? '',
      source: String(meta.source || '来源不明'),
      prompt: textFields.prompt ?? null,
      promptDecomposed: textFields.promptDecomposed ?? null,
      credit: meta.credit ?? null,
      license: meta.license ?? null,
      body: textFields.body ?? null,
      bodyClean: textFields.bodyClean ?? null,
      art: meta.art ?? null,
      frames: Array.isArray(meta.frames) ? meta.frames : [],
      src: meta.src ?? null,
      colour: meta.colour ?? null,
      thumb: hasThumb ? 'ready' : meta.thumb || (type === 'video' ? 'video' : 'none'),
      origin,
      importBatch: meta.importBatch ?? null,
      rating: Number(meta.rating) || 0,
      publishedAt: meta.publishedAt ?? null,
      dirty: [],
      deletedAt,
      schemaVersion: 1
    };
  }

  /** 索引里的 origin.path 是拼回绝对的，比较前换算成落库形态，否则每次都会判成"变了"。 */
  const comparable = (asset) => (asset && asset.origin
    ? { ...asset, origin: { ...asset.origin, path: relInside(asset.origin.path) } }
    : asset);

  const differing = (current, next) => Object.entries(next)
    .filter(([key, value]) => key !== 'id' && key !== 'dirty' && JSON.stringify(comparable(current)[key]) !== JSON.stringify(value))
    .map(([key]) => key);

  function applyOne(id, dir, deletedAt = null) {
    const asset = buildAsset(id, dir, deletedAt);
    if (!asset) return 'skipped';
    const current = getAsset(db, id);
    if (!current) {
      if (!dryRun) insertAsset(db, asset);
      return 'added';
    }
    const changed = differing(current, asset);
    if (!changed.length) return 'unchanged';
    if (!dryRun) scanWrite(db, id, Object.fromEntries(changed.map((key) => [key, asset[key]])));
    return 'updated';
  }

  const tally = { scanned: 0, added: 0, updated: 0, unchanged: 0, skipped: 0, trashed: 0 };
  const skipped = [];

  // 整个重建放一个事务里：不然每条记录一次 fsync，5000 条要 20 秒。
  const rebuild = () => {
    // 集合树以库根 metadata.json 为准
    for (const [index, item] of collections.entries()) {
      if (!item || !item.name) continue;
      upsertCollection(db, {
        name: item.name,
        sort: Number(item.sort) || (index + 1) * 10,
        tidySkill: item.tidySkill || '',
        decomposeSkill: item.decomposeSkill || ''
      });
    }
    for (const id of listItemIds(libraryDir)) {
      tally.scanned += 1;
      const result = applyOne(id, itemDir(libraryDir, id));
      if (result === 'skipped') { tally.skipped += 1; skipped.push(id); }
      else tally[result] += 1;
    }
    for (const id of listTrashIds(libraryDir)) {
      tally.scanned += 1;
      // 已存在的回收站记录保留原 deletedAt，避免每次 reindex 刷新删除时间。
      const current = getAsset(db, id);
      const deletedAt = (current && current.deletedAt) || now;
      const result = applyOne(id, trashDirPath(libraryDir, id), deletedAt);
      if (result === 'skipped') { tally.skipped += 1; skipped.push(id); }
      else { tally[result] += 1; if (result !== 'unchanged') tally.trashed += 1; }
    }
  };

  if (dryRun) rebuild(); else transaction(db, rebuild);

  // 计数器：文件里的值和磁盘上的最大编号取较大者，只增不减
  if (!dryRun) {
    const last = Math.max(Number(libraryMeta.lastId) || 0, maxItemId(libraryDir));
    writeLibraryMeta(libraryDir, { lastId: last });
  }

  return {
    ...tally,
    skippedIds: skipped.slice(0, 20),
    collections: collections.length,
    cleanedIncoming: cleaned,
    legacyEntries: countLegacyEntries(libraryDir),
    ms: Date.now() - started
  };
}

/** 老布局（uploads/、gallery/）里的条目数：重建索引不会恢复它们，迁移前要看得见。 */
export function countLegacyEntries(libraryDir) {
  return ['uploads', 'gallery']
    .map((name) => {
      try { return fs.readdirSync(path.join(libraryDir, name)).length; } catch { return 0; }
    })
    .reduce((sum, n) => sum + n, 0);
}
