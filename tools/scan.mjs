// 命令行导入：node tools/scan.mjs  —— 扫一遍 Eagle 库，打报告，不动 Eagle 库本身。
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDb } from '../server/db.mjs';
import { scanEagle } from '../server/scan.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const libraryDir = process.env.LIB_DIR || path.join(root, 'library');
const eagleDir = process.env.EAGLE_LIB;
if (!eagleDir) {
  console.error('没有配置 Eagle 库目录。用法：\n  EAGLE_LIB=<Eagle 库路径> node tools/scan.mjs');
  process.exit(1);
}

const db = openDb(libraryDir);
const report = await scanEagle(db, eagleDir);
db.close();

console.log(JSON.stringify(report, null, 2));
console.log(
  '\n扫描 ' + report.scanned + ' 条：新增 ' + report.added +
  '，更新 ' + report.updated + '，未变 ' + report.unchanged +
  '，跳过已删除 ' + report.skippedDeleted +
  '\n来源失效 ' + report.missing + '，缺缩略图 ' + report.noThumb +
  '，人工字段被保留 ' + report.dirtyKept +
  '\n耗时 ' + (report.ms / 1000).toFixed(1) + 's'
);
