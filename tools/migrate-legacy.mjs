// 把老布局的素材搬进「一素材一目录」（ADR 0028）。第一批只做视频转录集合。
//
//   node tools/migrate-legacy.mjs --collection 视频转录 --dry-run   先看会搬什么
//   node tools/migrate-legacy.mjs --collection 视频转录             真搬
//
// 三条纪律：
// 1. **只复制不搬走**：老 gallery/uploads 里的文件原样留着，验证没问题之后再单独清。
// 2. **不删不改人工字段**：只重写 origin（路径指向素材目录）、frames、thumb 这类结构字段。
// 3. 已经在 items/ 下的素材一律跳过，重跑不会复制第二份。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDb, listAssets, writeAsset } from '../server/db.mjs';
import { ensureLayout, createItem, abort, itemDir, itemRelDir } from '../server/assetdir.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// metadata.json 里放什么：权威字段与来源信息；派生值（bytes/dims/thumb/colour）不写。
const META_KEYS = [
  'id', 'title', 'type', 'collection', 'tags', 'ext', 'width', 'height', 'source', 'rating',
  'favorite', 'author', 'publishedAt', 'status', 'version', 'pages', 'duration', 'credit',
  'license', 'frames', 'origin', 'importBatch', 'shotAt', 'createdAt', 'updatedAt'
];
const TEXTS = { body: 'body', bodyClean: 'bodyClean', prompt: 'prompt', promptDecomposed: 'promptDecomposed', desc: 'desc' };

/** 第 0 帧在根，其余帧进 frames/；来源缩略图加 thumb- 前缀。 */
function frameName(rel, index) {
  const base = path.basename(rel);
  return index === 0 ? base : path.posix.join('frames', base);
}
function thumbName(rel, index) {
  const base = 'thumb-' + path.basename(rel);
  return index === 0 ? base : path.posix.join('frames', base);
}

/**
 * 迁一个集合。返回报告：搬了几条、跳过几条、哪些帧文件已经不在盘上。
 * 不传 collection 就迁全库的老布局素材。
 */
export function migrateCollection({ libraryDir, collection = '', dryRun = false, limit = 0 } = {}) {
  ensureLayout(libraryDir);
  const db = openDb(libraryDir);
  const report = {
    collection: collection || '(全部)',
    scanned: 0, migrated: 0, skippedExisting: 0, skippedNoOrigin: 0, missingFiles: [], noFiles: 0,
    failures: [], bytes: 0, dryRun
  };

  const rows = listAssets(db).filter((row) => !collection || row.collection === collection);
  for (const row of rows) {
    if (limit && report.migrated >= limit) break;
    report.scanned += 1;
    if (fs.existsSync(itemDir(libraryDir, row.id))) { report.skippedExisting += 1; continue; }

    const origin = row.origin || {};
    // 新布局的素材（origin.path 已经指向 items/）不用搬。
    if (origin.path && path.posix.normalize(String(origin.path).split(path.sep).join('/')).startsWith('items/')) {
      report.skippedExisting += 1;
      continue;
    }
    const baseDir = origin.path || '';
    const list = Array.isArray(origin.files) && origin.files.length
      ? origin.files
      : (origin.file ? [origin.file] : []);
    if (!baseDir && !list.length) { report.skippedNoOrigin += 1; continue; }

    // 帧文件：按顺序命名，缺的文件单独报出来（不猜也不编）。
    const copyFiles = [];
    const files = [];
    list.forEach((rel, index) => {
      if (!rel) return;
      const src = baseDir ? path.join(baseDir, rel) : '';
      if (!src || !fs.existsSync(src)) { report.missingFiles.push({ id: row.id, file: rel }); return; }
      const name = frameName(rel, files.length);
      files.push(name);
      copyFiles.push({ name, linkFrom: src });
      report.bytes += fs.statSync(src).size;
      report.files = (report.files || 0) + 1;
    });
    const thumbs = [];
    const thumbList = Array.isArray(origin.thumbs) && origin.thumbs.length
      ? origin.thumbs
      : (origin.thumb ? [origin.thumb] : []);
    thumbList.forEach((rel, index) => {
      if (!rel) return;
      const src = baseDir ? path.join(baseDir, rel) : '';
      if (!src || !fs.existsSync(src)) return;
      const name = thumbName(rel, index);
      thumbs.push(name);
      copyFiles.push({ name, linkFrom: src });
    });
    if (!files.length) report.noFiles += 1;

    if (dryRun) { report.migrated += 1; continue; }

    const newOrigin = {
      ...origin,
      path: itemRelDir(row.id),
      file: files[0] || null,
      files,
      thumbs,
      missing: files.length === 0 && list.length > 0
    };
    const metaSource = { ...row, origin: newOrigin, frames: files.map((_, i) => i) };
    const meta = Object.fromEntries(META_KEYS.filter((key) => metaSource[key] !== undefined).map((key) => [key, metaSource[key]]));
    const texts = {};
    for (const [field, col] of Object.entries(TEXTS)) {
      if (typeof row[col] === 'string' && row[col].trim()) texts[field] = row[col];
    }

    // 文件先落地（createItem 内部：.incoming → 原子 commit），再更新索引。
    // 单条失败不拖垮整批：记下来继续，重跑会跳过已经搬好的那些。
    try {
      createItem(libraryDir, row.id, { meta, texts, files: copyFiles });
      // 只改结构字段：人工字段与 updatedAt 一概不动（迁移不是"最近用过"）
      writeAsset(db, row.id, {
        origin: newOrigin,
        frames: metaSource.frames,
        thumb: files.length ? 'ready' : 'none'
      });
      report.migrated += 1;
    } catch (err) {
      report.failures.push({ id: row.id, error: String((err && err.message) || err) });
      abort(libraryDir, row.id);
    }
  }

  db.close();
  return report;
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1]);
if (isMain) {
  const args = process.argv.slice(2);
  const at = (flag) => { const i = args.indexOf(flag); return i >= 0 ? args[i + 1] : null; };
  const report = migrateCollection({
    libraryDir: process.env.LIB_DIR || path.join(root, 'library'),
    collection: at('--collection') || '',
    dryRun: args.includes('--dry-run'),
    limit: Number(at('--limit') || 0)
  });
  console.log(JSON.stringify(report, null, 2));
  if (report.failures.length) {
    console.log('⚠ ' + report.failures.length + ' 条搬失败（大多是同步盘瞬时占用）：直接重跑，已搬好的会跳过');
  }
  if (report.missingFiles.length) {
    console.log('⚠ 有 ' + report.missingFiles.length + ' 个帧文件已经不在盘上（这些素材标了 missing，条目本身没动）');
  }
}
