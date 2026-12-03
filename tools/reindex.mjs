// 命令行重建索引：node tools/reindex.mjs [--dry-run]
// 实现在 server/reindex.mjs（网页上的「重建索引」走同一个函数）。
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDb } from '../server/db.mjs';
import { ensureLayout } from '../server/assetdir.mjs';
import { reindexLibrary } from '../server/reindex.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const libraryDir = process.env.LIB_DIR || path.join(root, 'library');
const dryRun = process.argv.includes('--dry-run');

ensureLayout(libraryDir);
const db = openDb(libraryDir);
const report = reindexLibrary(db, libraryDir, { dryRun });
db.close();

console.log(JSON.stringify(report, null, 2));
if (report.legacyEntries) {
  console.warn('⚠ 库目录里还有 ' + report.legacyEntries + ' 个老布局条目（uploads/、gallery/）：reindex 只认 items/，' +
    '这些素材要等迁移工具搬完才会出现在索引里。迁移完成前别删 atlas.sqlite。');
}
if (dryRun) console.log('（dry-run：只统计，没写索引）');
