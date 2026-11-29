// 进程入口：一个 Node 进程同时服务静态前端与 /api，只监听 127.0.0.1。
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { exec } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { openDb } from './db.mjs';
import { seedFromPrototype } from './seed.mjs';
import { createApi } from './api.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const STATIC_FILES = new Set(['/index.html', '/asset-detail.html']);
const STATIC_DIRS = ['css', 'js', 'assets'];

const MIME = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp',
  '.svg': 'image/svg+xml', '.gif': 'image/gif', '.ico': 'image/x-icon', '.avif': 'image/avif',
  '.mp4': 'video/mp4', '.md': 'text/markdown; charset=utf-8'
};

function serveStatic(req, res, root) {
  const url = new URL(req.url, 'http://127.0.0.1');
  let pathname = decodeURIComponent(url.pathname);
  if (pathname === '/') pathname = '/index.html';

  const allowed = STATIC_FILES.has(pathname) || STATIC_DIRS.includes(pathname.split('/')[1]);
  if (!allowed) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    return res.end('404');
  }
  const file = path.resolve(root, '.' + pathname);
  if (!file.startsWith(root + path.sep) || file.includes('..' + path.sep)) {
    res.writeHead(403).end('403');
    return;
  }
  let stat;
  try { stat = fs.statSync(file); } catch {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    return res.end('404');
  }
  if (!stat.isFile()) {
    res.writeHead(404).end('404');
    return;
  }
  res.writeHead(200, {
    'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream',
    'Content-Length': stat.size,
    'Cache-Control': pathname.endsWith('.html') ? 'no-cache' : 'no-cache'
  });
  fs.createReadStream(file).pipe(res);
}

export function startServer({
  port = Number(process.env.PORT || 7788),
  host = process.env.HOST || '127.0.0.1',
  root = ROOT,
  libraryDir = process.env.LIB_DIR || path.join(ROOT, 'library'),
  eagleDir = process.env.EAGLE_LIB || 'E:\\学龙.library',
  poolsDir = process.env.POOLS_DIR || path.join(root, 'pools'),
  seed = true
} = {}) {
  fs.mkdirSync(libraryDir, { recursive: true });
  const db = openDb(libraryDir);
  const seedResult = seed ? seedFromPrototype(db, root) : { seeded: 0, skipped: true };
  const api = createApi({ db, root, libraryDir, eagleDir, poolsDir });

  const server = http.createServer((req, res) => {
    api(req, res).then((handled) => {
      if (!handled && !res.headersSent && !res.writableEnded) serveStatic(req, res, root);
    }).catch((err) => {
      console.error('[server]', err);
      if (!res.headersSent) res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('500');
    });
  });

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      server.removeListener('error', reject);
      const actual = server.address().port;
      resolve({
        server,
        db,
        port: actual,
        url: 'http://' + host + ':' + actual,
        libraryDir,
        seedResult,
        close: () => new Promise((done) => {
          server.close(() => { try { db.close(); } catch {} done(); });
        })
      });
    });
  });
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isMain) {
  startServer().then((app) => {
    console.log('Atlas 素材库已启动：' + app.url);
    // run.bat 双击启动时开浏览器；监听成功才开，不用猜启动要多久
    if (process.env.ATLAS_OPEN) exec('start "" "' + app.url + '"');
    if (app.seedResult.seeded) console.log('已灌入样本素材 ' + app.seedResult.seeded + ' 条');
    console.log('库目录：' + app.libraryDir);
    console.log('导入 Eagle 库：POST ' + app.url + '/api/scan （或 npm run scan）');
  }).catch((err) => {
    if (err && err.code === 'EADDRINUSE') {
      console.error('端口 ' + (process.env.PORT || 7788) + ' 被占用。换一个：PORT=7789 npm start');
      process.exit(1);
    }
    console.error('启动失败：', err);
    process.exit(1);
  });
}
