// 把已导入的生图集图片（原图 + 缩略图）复制进 library/gallery/，让素材库不再依赖外部仓库。
// 只复制素材实际引用的文件，按原来的相对路径摆放；复制完再把 origin.path 指向库内。
// 中断可重跑：已存在且大小一致的文件会跳过。
//
//   node tools/localize-prompts.mjs            复制并改写 origin.path
//   node tools/localize-prompts.mjs --verify   只检查，不复制不写库
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDb, transaction } from '../server/db.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const libraryDir = process.env.LIB_DIR || path.join(root, 'library');
const targetRoot = path.join(libraryDir, 'gallery');
const VERIFY = process.argv.includes('--verify');
const CONCURRENCY = 16;

const db = openDb(libraryDir);
const rows = db.prepare("SELECT id, origin FROM assets WHERE origin LIKE '%\"system\":\"gallery\"%'").all();
if (!rows.length) {
  console.log('库里没有生图集素材，先跑 tools/import-prompts.mjs');
  process.exit(0);
}

const sources = new Set();
const report = { assets: rows.length, files: 0, copied: 0, skipped: 0, missing: 0, bytes: 0 };
const missingList = [];
const plans = [];

for (const row of rows) {
  let origin;
  try { origin = JSON.parse(row.origin); } catch { continue; }
  plans.push({ id: row.id, origin });
  for (const rel of [...(origin.files || []), ...(origin.thumbs || [])]) {
    if (rel && !sources.has(rel)) sources.add(rel);
  }
}
report.files = sources.size;
const sourceRoots = new Set(plans.map((p) => p.origin.path));
if (sourceRoots.size !== 1) {
  console.log('素材来自多个来源目录，按目录分别处理后再统一：' + [...sourceRoots].join(' | '));
  process.exit(1);
}
const sourceRoot = [...sourceRoots][0];
console.log('素材 ' + report.assets + ' 条，需要 ' + report.files + ' 个文件');
console.log(sourceRoot + '  →  ' + targetRoot);

if (VERIFY) {
  let present = 0;
  let absent = 0;
  for (const rel of sources) {
    if (fs.existsSync(path.join(targetRoot, rel))) present += 1; else absent += 1;
  }
  const stale = plans.filter((p) => p.origin.path !== targetRoot).length;
  console.log('库内已有 ' + present + ' 个，缺 ' + absent + ' 个');
  console.log('origin.path 仍指向别处的素材：' + stale + ' 条');
  db.close();
  process.exit(absent === 0 && stale === 0 ? 0 : 1);
}

// 先复制：复制阶段失败时 origin 仍指向原仓库，库只是多了一份拷贝，不会坏。
const list = [...sources];
let cursor = 0;
let done = 0;
async function worker() {
  for (;;) {
    const i = cursor++;
    if (i >= list.length) return;
    const rel = list[i];
    const src = path.join(sourceRoot, rel);
    const dst = path.join(targetRoot, rel);
    try {
      const st = fs.statSync(src);
      if (fs.existsSync(dst) && fs.statSync(dst).size === st.size) {
        report.skipped += 1;
        report.bytes += st.size;
      } else {
        fs.mkdirSync(path.dirname(dst), { recursive: true });
        await fs.promises.copyFile(src, dst);
        report.copied += 1;
        report.bytes += st.size;
      }
    } catch {
      report.missing += 1;
      if (missingList.length < 20) missingList.push(rel);
    }
    done += 1;
    if (done % 5000 === 0) console.log('  ' + done + ' / ' + list.length);
  }
}
await Promise.all(Array.from({ length: CONCURRENCY }, worker));

console.log('复制完成：新增 ' + report.copied + '，已存在 ' + report.skipped + '，缺失 ' + report.missing +
  '，共 ' + (report.bytes / 1073741824).toFixed(2) + ' GB');
if (report.missing) {
  // 源仓库本来就缺这些文件（下载时就漏了）。仍然指向库内，只是那几帧显示占位图。
  console.log('警告：' + report.missing + ' 个源文件在仓库里就不存在，对应素材的这几帧会显示占位：');
  for (const rel of missingList) console.log('  - ' + rel);
}

// 再改写：所有生图集素材指向库内副本。
transaction(db, () => {
  const stmt = db.prepare('UPDATE assets SET origin = ? WHERE id = ?');
  for (const plan of plans) {
    const next = { ...plan.origin, path: targetRoot, localizedFrom: plan.origin.path };
    stmt.run(JSON.stringify(next), plan.id);
  }
});
const left = db.prepare("SELECT id, origin FROM assets WHERE origin LIKE '%\"system\":\"gallery\"%'").all()
  .filter((r) => { try { return JSON.parse(r.origin).path !== targetRoot; } catch { return true; } });
db.close();
console.log('origin.path 已指向库内；仍未指过去的：' + left.length);
console.log('现在可以删除原仓库的图片，素材库不再依赖它。');
