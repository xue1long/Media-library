// 把库搬到另一个目录（典型用途：搬进 OneDrive 同步文件夹）。
// 三件事：拷文件（跳过机器私有的东西）、把 origin.path 从绝对改成相对库目录、搬完自检。
//
//   node tools/library-move.mjs --to "D:\OneDrive\Atlas-library"          # 只打印计划
//   node tools/library-move.mjs --to "D:\OneDrive\Atlas-library" --apply  # 真搬
//
// 搬完后在仓库根做一次目录联接，所有入口（server + 11 个 tools + 2 个 python）就都指向新位置：
//   mklink /J "E:\002-素材收集\imge\library" "D:\OneDrive\Atlas-library"
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { openDb, transaction } from '../server/db.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// 机器私有 / 一次性产物：不进同步盘（登录态会被两台机器抢，pid 文件是别的机器的进程号）。
const SKIP_DIRS = ['browser'];
const SKIP_FILES = ['bili-cookies.txt', 'xhs-cookies.txt', '.atlas-lock.json', 'atlas.db'];
const SKIP_PREFIX = ['.server-'];
const SKIP_EXT = ['.pid', '.old', '.log', '.usage'];

const args = process.argv.slice(2);
const toIndex = args.indexOf('--to');
const dest = toIndex >= 0 ? path.resolve(args[toIndex + 1] || '') : '';
const apply = args.includes('--apply');
const source = path.resolve(process.env.LIB_DIR || path.join(ROOT, 'library'));

function fail(msg) {
  console.error('[x] ' + msg);
  process.exit(1);
}

if (!dest) fail('用法：node tools/library-move.mjs --to <目标目录> [--apply]');
if (dest === source) fail('目标目录和库目录是同一个：' + dest);
if (!fs.existsSync(path.join(source, 'atlas.sqlite'))) fail('源库没有 atlas.sqlite：' + source);

// 服务还在往库里写，这时候拷出来的是半个库。
const running = fs.existsSync(source)
  ? fs.readdirSync(source).filter((n) => /^\.server-\d+\.pid$/.test(n))
  : [];
if (running.length) fail('服务还开着（' + running.join(', ') + '）。先关掉再搬，否则拷出来的是半个库。');

const skipDir = (d) => SKIP_DIRS.includes(d);
const skipFile = (f) => SKIP_FILES.includes(f) || SKIP_PREFIX.some((p) => f.startsWith(p)) || SKIP_EXT.includes(path.extname(f));

function walk(dir, base = '') {
  const out = { files: [], bytes: 0 };
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (base === '' && skipDir(entry.name)) continue;
      const sub = walk(full, base ? base + '/' + entry.name : entry.name);
      out.files.push(...sub.files);
      out.bytes += sub.bytes;
    } else if (!skipFile(entry.name)) {
      out.files.push(base ? base + '/' + entry.name : entry.name);
      out.bytes += fs.statSync(full).size;
    }
  }
  return out;
}

const plan = walk(source);
console.log('源库：' + source);
console.log('目标：' + dest + (fs.existsSync(dest) ? '（已存在）' : '（新建）'));
console.log('要拷：' + plan.files.length + ' 个文件 / ' + (plan.bytes / 1024 / 1024 / 1024).toFixed(2) + ' GB');
console.log('跳过：' + SKIP_DIRS.map((d) => d + '/').join(', ') + ' 与登录态、pid 文件（这些留在本机 .local）');

if (!apply) {
  console.log('\n只打印计划。加 --apply 执行。');
  process.exit(0);
}

// ---- 拷文件 ----
fs.mkdirSync(dest, { recursive: true });
const xd = ['/XD', ...SKIP_DIRS.map((d) => path.join(source, d))];
const xf = ['/XF', ...SKIP_FILES, ...SKIP_EXT.map((e) => '*' + e), '.server-*.pid', '.atlas-lock.json'];
let code = 0;
try {
  execFileSync('robocopy', [
    source, dest, '/E', '/MT:16', '/R:1', '/W:1', '/NFL', '/NDL', '/NJH', '/NJS',
    ...xd, ...xf
  ], { stdio: 'inherit' });
} catch (err) {
  code = typeof err.status === 'number' ? err.status : 16;
}
// robocopy 的退出码 0–7 都是正常（1 = 有文件被拷），≥8 才是真失败。
if (code >= 8) fail('robocopy 失败（退出码 ' + code + '），目标库不完整，先别切换。');

// ---- 改路径 ----
// 副本库里存的是**源**库的绝对路径（文件已按同样的相对位置摆好），所以基准是 source 而不是 dest。
const db = openDb(dest);
let changed = 0;
const outside = [];
transaction(db, () => {
  const rows = db.prepare("SELECT id, origin FROM assets WHERE json_valid(origin) AND json_extract(origin, '$.path') IS NOT NULL").all();
  for (const row of rows) {
    const origin = JSON.parse(row.origin);
    const p = origin.path;
    if (!p || !path.isAbsolute(p)) continue;
    const rel = path.relative(source, p);
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) { outside.push({ id: row.id, path: p }); continue; }
    const next = rel.split(path.sep).join('/');
    db.prepare("UPDATE assets SET origin = json_set(origin, '$.path', ?) WHERE id = ?").run(next, row.id);
    changed += 1;
  }
});
console.log('\norigin.path 改成相对：' + changed + ' 条');
if (outside.length) {
  console.log('留在库外（原样保留绝对路径，多是 Eagle 库）：' + outside.length + ' 条');
  for (const s of outside.slice(0, 5)) console.log('  ' + s.id + ' → ' + s.path);
}

// ---- 自检 ----
const missing = [];
for (const row of db.prepare("SELECT id, origin FROM assets WHERE json_valid(origin) AND json_extract(origin, '$.files[0]') IS NOT NULL").all()) {
  const origin = JSON.parse(row.origin);
  const base = path.join(dest, origin.path || '');
  if (!fs.existsSync(path.join(base, origin.files[0]))) missing.push(row.id);
}
const total = Number(db.prepare('SELECT COUNT(*) AS n FROM assets WHERE deletedAt IS NULL').get().n);
const absoluteLeft = Number(db.prepare("SELECT COUNT(*) AS n FROM assets WHERE json_valid(origin) AND json_extract(origin, '$.path') LIKE '%:\\%'").get().n);
db.close();

console.log('\n自检：');
console.log('  库里素材：' + total + ' 条');
console.log('  首帧文件找不到：' + missing.length + ' 条' + (missing.length ? '（例：' + missing.slice(0, 3).join(', ') + '）' : ''));
console.log('  origin.path 仍是绝对路径：' + absoluteLeft + ' 条' + (absoluteLeft === outside.length ? '（都是库外的，正常）' : '（其中有该改没改的，别切换）'));
if (missing.length) {
  console.log('\n[!] 有素材的首帧在目标库找不到。先别删源库，查一遍再切换。');
  process.exit(2);
}

console.log('\n下一步（Windows）：');
console.log('  mklink /J "' + path.join(ROOT, 'library') + '" "' + dest + '"');
console.log('先把登录态和 Playwright 档案挪到本机 .local，再起服务验证，最后才删源库。');
