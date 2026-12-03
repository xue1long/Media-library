// 跨库迁移：把另一个库（老布局）里的素材按「一素材一目录」搬进本库（ADR 0028）。
// 源库只读打开；文件从源库目录复制；索引行按原 id 原样插入目标库（人工字段、dirty、来源槽位都保真）。
//
//   node tools/adopt-library.mjs --from D:\OneDrive\Atlas-library --to .\library --dry-run
//   node tools/adopt-library.mjs --from D:\OneDrive\Atlas-library --to .\library --limit 20
//   node tools/adopt-library.mjs --from D:\OneDrive\Atlas-library --to .\library
//
// --collections "AI 生图参考,MJ 社区样本" 只搬这些；默认搬源库里除「视频转录」外的全部集合。
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { openDb, insertAsset, collectionSummary } from '../server/db.mjs';
import { ensureLayout, createItem, itemDir, itemRelDir, readLibraryMeta, writeLibraryMeta } from '../server/assetdir.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SKIP_COLLECTIONS = new Set(['视频转录']); // 已经迁完的，不动

const TEXTS = { body: 'body', bodyClean: 'bodyClean', prompt: 'prompt', promptDecomposed: 'promptDecomposed', desc: 'desc' };
const META_KEYS = [
  'id', 'title', 'type', 'collection', 'tags', 'ext', 'width', 'height', 'source', 'rating',
  'favorite', 'author', 'publishedAt', 'status', 'version', 'pages', 'duration', 'credit',
  'license', 'frames', 'origin', 'importBatch', 'shotAt', 'createdAt', 'updatedAt'
];

/** 第 0 帧在根，其余帧进 frames/；缩略图加 thumb- 前缀（同素材内不会重名，已核）。 */
const frameName = (rel, index) => (index === 0 ? path.basename(rel) : path.posix.join('frames', path.basename(rel)));
const thumbName = (rel, index) => {
  const base = 'thumb-' + path.basename(rel);
  return index === 0 ? base : path.posix.join('frames', base);
};

const parse = (text, fallback) => { try { return JSON.parse(text); } catch { return fallback; } };

export function adoptLibrary({
  from, to, collections = null, dryRun = false, limit = 0, srcRoots = [], log = () => {}
} = {}) {
  if (!fs.existsSync(path.join(from, 'atlas.sqlite'))) throw new Error('源库没有 atlas.sqlite：' + from);
  if (path.resolve(from) === path.resolve(to)) throw new Error('源库和目标库是同一个目录');
  ensureLayout(to);

  const src = new DatabaseSync(path.join(from, 'atlas.sqlite'), { readOnly: true });
  const dest = openDb(to);
  const destColumns = new Set(dest.prepare('PRAGMA table_info(assets)').all().map((r) => r.name));
  const wanted = collections && collections.length ? new Set(collections) : null;

  const rows = src.prepare('SELECT * FROM assets WHERE deletedAt IS NULL ORDER BY collection, id').all()
    .filter((r) => (wanted ? wanted.has(r.collection) : !SKIP_COLLECTIONS.has(r.collection)));

  const report = {
    from, to, dryRun,
    scanned: rows.length,
    adopted: 0, skippedExisting: 0,
    files: 0, bytes: 0, noFiles: 0,
    missingFiles: [], failures: [],
    perCollection: {}
  };
  const bump = (name) => {
    if (!report.perCollection[name]) report.perCollection[name] = { rows: 0, adopted: 0, files: 0, bytes: 0, missing: 0, failed: 0 };
    return report.perCollection[name];
  };

  for (const row of rows) {
    const cell = bump(row.collection || '(未分类)');
    cell.rows += 1;
    if (limit && report.adopted >= limit) break;
    if (fs.existsSync(itemDir(to, row.id))) { report.skippedExisting += 1; continue; }

    let itemBytes = 0;
    const origin = parse(row.origin, {}) || {};
    const baseDir = origin.path ? path.join(from, origin.path) : '';
    const fileList = (parse(row.files || '[]', []) || []).slice();
    const originFiles = Array.isArray(origin.files) && origin.files.length ? origin.files : fileList;

    const copyFiles = [];
    const files = [];
    const missing = [];
    originFiles.forEach((rel, index) => {
      if (!rel) return;
      const abs = baseDir ? path.join(baseDir, rel) : '';
      if (!abs || !fs.existsSync(abs)) { missing.push(rel); return; }
      const name = frameName(rel, index);
      files.push(name);
      copyFiles.push({ name, copyFrom: abs });
      report.files += 1;
      report.bytes += fs.statSync(abs).size;
      itemBytes += fs.statSync(abs).size;
    });

    // 缩略图：和原图是同一个文件的直接复用，不复制第二份
    const originThumbs = Array.isArray(origin.thumbs) && origin.thumbs.length ? origin.thumbs : [];
    const thumbs = [];
    originThumbs.forEach((rel, index) => {
      if (!rel) return;
      const originalRel = originFiles[index];
      if (originalRel && rel === originalRel) { thumbs.push(files[index] || null); return; }
      const abs = baseDir ? path.join(baseDir, rel) : '';
      if (!abs || !fs.existsSync(abs)) return;
      const name = thumbName(rel, index);
      thumbs.push(name);
      copyFiles.push({ name, copyFrom: abs });
      report.files += 1;
      report.bytes += fs.statSync(abs).size;
      itemBytes += fs.statSync(abs).size;
    });

    // 早期样例（seed）：图片在仓库 assets/ 下，按 src 找一份能用的复制进来
    let srcRel = row.src || null;
    if (!files.length && srcRel) {
      for (const base of srcRoots) {
        const abs = path.join(base, srcRel);
        if (!fs.existsSync(abs)) continue;
        const name = path.basename(srcRel);
        files.push(name);
        copyFiles.push({ name, copyFrom: abs });
        report.files += 1;
        report.bytes += fs.statSync(abs).size;
        itemBytes += fs.statSync(abs).size;
        srcRel = null;
        break;
      }
    }

    if (missing.length) {
      cell.missing += missing.length;
      report.missingFiles.push({ id: row.id, collection: row.collection, files: missing });
    }
    if (!files.length) report.noFiles += 1;

    if (dryRun) { report.adopted += 1; cell.adopted += 1; continue; }

    const newOrigin = {
      ...origin,
      path: itemRelDir(row.id),
      file: files[0] || null,
      files,
      thumbs: thumbs.filter(Boolean),
      missing: files.length === 0
    };
    const frames = files.map((_, index) => index);
    const metaSource = {
      ...row,
      tags: parse(row.tags || '[]', []),
      favorite: !!row.favorite,
      frames,
      origin: newOrigin,
      src: null
    };
    const meta = Object.fromEntries(META_KEYS.filter((key) => metaSource[key] !== undefined).map((key) => [key, metaSource[key]]));
    const texts = {};
    for (const [field, column] of Object.entries(TEXTS)) {
      if (typeof row[column] === 'string' && row[column].trim()) texts[field] = row[column];
    }
    const asset = {
      id: row.id,
      title: row.title,
      type: row.type,
      collection: row.collection,
      tags: metaSource.tags,
      ext: row.ext,
      dims: row.dims,
      width: row.width,
      height: row.height,
      bytes: Number(row.bytes) || itemBytes,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
      lastUsed: row.lastUsed,
      shotAt: row.shotAt,
      author: row.author,
      uses: row.uses,
      favorite: !!row.favorite,
      status: row.status,
      version: row.version,
      pages: row.pages,
      duration: row.duration,
      desc: row.desc,
      source: row.source,
      prompt: row.prompt,
      promptDecomposed: row.promptDecomposed,
      credit: row.credit,
      license: row.license,
      body: row.body,
      bodyClean: row.bodyClean,
      art: row.art,
      frames,
      src: null,
      colour: row.colour,
      thumb: files.length || thumbs.filter(Boolean).length ? 'ready' : (row.thumb || 'none'),
      origin: newOrigin,
      importBatch: row.importBatch,
      rating: row.rating,
      publishedAt: row.publishedAt,
      dirty: parse(row.dirty || '[]', []),
      deletedAt: null,
      schemaVersion: 1
    };
    const indexRow = Object.fromEntries(Object.entries(asset).filter(([key]) => destColumns.has(key)));

    try {
      // 文件先落地，索引后写；失败只影响这一条，重跑会跳过已成功的
      createItem(to, row.id, { meta, texts, files: copyFiles });
      insertAsset(dest, indexRow);
      report.adopted += 1;
      cell.adopted += 1;
      cell.files += files.length;
      cell.bytes += itemBytes;
    } catch (err) {
      report.failures.push({ id: row.id, collection: row.collection, error: String((err && err.message) || err) });
      cell.failed += 1;
      log('  失败 ' + row.id + '：' + err.message);
    }
  }

  // 集合清单：把源库里这些集合的定义并进目标库（同名保留目标已有值）
  if (!dryRun && report.adopted) {
    const sourceCollections = src.prepare('SELECT name, sort, tidySkill, decomposeSkill FROM collections').all()
      .filter((c) => (wanted ? wanted.has(c.name) : !SKIP_COLLECTIONS.has(c.name)));
    const destMeta = readLibraryMeta(to);
    const merged = new Map((destMeta.collections || []).map((c) => [c.name, c]));
    for (const c of sourceCollections) if (!merged.has(c.name)) merged.set(c.name, c);
    writeLibraryMeta(to, { collections: [...merged.values()].sort((a, b) => (Number(a.sort) || 0) - (Number(b.sort) || 0)) });
    report.collections = collectionSummary(dest).map((c) => c.name);
  }

  src.close();
  dest.close();
  return report;
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1]);
if (isMain) {
  const args = process.argv.slice(2);
  const at = (flag) => { const i = args.indexOf(flag); return i >= 0 ? args[i + 1] : null; };
  const from = at('--from');
  if (!from) { console.error('用法：--from <源库目录> [--to <目标库目录>] [--collections a,b] [--src-root <素材仓库>] [--dry-run] [--limit N]'); process.exit(1); }
  const to = at('--to') || path.join(root, 'library');
  const list = at('--collections');
  // 早期样例（seed）的图片在某个仓库的 assets/ 下：默认只看本项目和目标库，额外的用 --src-root 显式给。
  const srcRoots = [root, to];
  for (let i = 0; i < args.length; i += 1) if (args[i] === '--src-root' && args[i + 1]) srcRoots.push(args[i + 1]);
  const report = adoptLibrary({
    from,
    to,
    collections: list ? list.split(',').map((s) => s.trim()).filter(Boolean) : null,
    dryRun: args.includes('--dry-run'),
    limit: Number(at('--limit') || 0),
    srcRoots,
    log: (line) => console.log(line)
  });
  console.log(JSON.stringify(report, null, 2));
  if (report.failures.length) console.log('⚠ ' + report.failures.length + ' 条失败：直接重跑，已成功的会跳过');
}
