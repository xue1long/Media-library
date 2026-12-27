// 进程入口：一个 Node 进程同时服务静态前端与 /api，只监听 127.0.0.1。
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { exec } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { openDb } from './db.mjs';
import { ensureLayout, cleanIncoming } from './assetdir.mjs';
import { seedFromPrototype } from './seed.mjs';
import { createApi } from './api.mjs';
import { startWatcher } from './watch.mjs';
import { createPlugins } from './plugins.mjs';
import { snapshotLibrary, warnConflictCopies, warnOtherWriter } from './library-guard.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const STATIC_FILES = new Set(['/index.html', '/asset-detail.html']);
const STATIC_DIRS = ['css', 'js', 'assets'];

const MIME = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp',
  '.svg': 'image/svg+xml', '.gif': 'image/gif', '.ico': 'image/x-icon', '.avif': 'image/avif',
  '.mp4': 'video/mp4', '.md': 'text/markdown; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8'
};

function serveStatic(req, res, root, plugins, pluginsDir) {
  const url = new URL(req.url, 'http://127.0.0.1');
  let pathname = decodeURIComponent(url.pathname);
  if (pathname === '/') pathname = '/index.html';

  // 插件自带的前端脚本从插件目录出，不经过仓库根的静态白名单。
  const pluginFile = pathname.startsWith('/plugins/') ? plugins.resolveAsset(pathname) : null;
  if (pathname.startsWith('/plugins/') && !pluginFile) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    return res.end('404');
  }

  const directory = pathname.split('/')[1];
  const entry = STATIC_FILES.has(pathname);
  const allowed = pluginFile || entry || STATIC_DIRS.includes(directory);
  if (!allowed) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    return res.end('404');
  }
  const requested = pluginFile || path.resolve(root, '.' + pathname);
  if (!pluginFile && !entry && !requested.startsWith(path.resolve(root, directory) + path.sep)) {
    res.writeHead(403).end('403');
    return;
  }
  let file, stat;
  try {
    // 以白名单目录本身为边界，目录链接和插件内部的链接都不能越界。
    const base = fs.realpathSync(pluginFile ? pluginsDir : root);
    const allowedPath = path.join(base, pluginFile ? pathname.split('/')[2] : directory);
    file = fs.realpathSync(requested);
    if (entry ? file !== allowedPath : !file.startsWith(allowedPath + path.sep)) {
      return res.writeHead(403).end('403');
    }
    stat = fs.statSync(file);
  } catch {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    return res.end('404');
  }
  if (!stat.isFile()) {
    res.writeHead(404).end('404');
    return;
  }
  // 插件界面入口：注入它的 ui.js，插件自己调 AtlasPlugins.register()（见 js/plugins.js）。
  const uiTags = pathname === '/index.html' ? plugins.uiTags() : [];
  if (uiTags.length) {
    const tags = uiTags.map((u) => '<script src="' + u + '"></script>').join('\n');
    res.writeHead(200, { 'Content-Type': MIME['.html'], 'Cache-Control': 'no-cache' });
    return res.end(fs.readFileSync(file, 'utf8').replace('</body>', tags + '\n</body>'));
  }
  res.writeHead(200, {
    'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream',
    'Content-Length': stat.size,
    'Cache-Control': pathname.endsWith('.html') ? 'no-cache' : 'no-cache'
  });
  fs.createReadStream(file).pipe(res);
}

// 后台任务（监控巡检）抛出来的异常不该静默带走整个服务；记日志、继续跑。
process.on('unhandledRejection', (err) => console.error('[unhandledRejection]', err));
process.on('uncaughtException', (err) => console.error('[uncaughtException]', err));

export async function startServer({
  port = Number(process.env.PORT || 7788),
  host = process.env.HOST || '127.0.0.1',
  root = ROOT,
  libraryDir = process.env.LIB_DIR || path.join(ROOT, 'library'),
  // 机器私有：登录态、Playwright 档案、数据库快照。不进同步盘——两台机器共用一份 cookie 会和浏览器打架。
  privateDir = process.env.PRIVATE_DIR || path.join(ROOT, '.local'),
  // 外部数据源一律显式传，不给默认值：项目自包含，换台机器不该悄悄读到别人的目录。
  eagleDir = process.env.EAGLE_LIB || '',
  poolsDir = process.env.POOLS_DIR || path.join(root, 'pools'),
  pluginsDir = process.env.PLUGINS_DIR || path.join(root, 'plugins'),
  skillsDir = '',
  seed = true,
  watch = true
} = {}) {
  fs.mkdirSync(libraryDir, { recursive: true });
  fs.mkdirSync(path.join(privateDir, 'browser'), { recursive: true });
  // 一素材一目录的骨架：items/ 存素材，.incoming/ 是写入暂存，.trash/ 是回收站（ADR 0028）。
  // 上次崩在写入中途的残渣在这里清掉：目录没 commit 就不算素材。
  ensureLayout(libraryDir);
  const cleanedIncoming = cleanIncoming(libraryDir);
  if (cleanedIncoming) console.log('[library] 清掉 ' + cleanedIncoming + ' 个未完成的写入暂存目录');
  const db = openDb(libraryDir);
  // 防护只对真库有意义；测试起的是临时库，不该往本机 .local 里写快照和锁。
  const guarded = !process.env.NODE_TEST_CONTEXT;
  if (guarded) {
    warnConflictCopies(libraryDir);
    snapshotLibrary(db, libraryDir, privateDir);
  }
  const releaseLock = guarded ? warnOtherWriter(libraryDir) : () => {};
  const seedResult = seed ? seedFromPrototype(db, root) : { seeded: 0, skipped: true };
  // 插件：启动时扫一遍并加载。装完要重启才生效——ESM 模块缓存 + 重复注册的失败模式比重启两秒贵（ADR 0031）。
  const plugins = createPlugins({ dir: pluginsDir, libraryDir, privateDir });
  await plugins.load();
  const api = createApi({ db, root, libraryDir, privateDir, eagleDir, poolsDir, skillsDir, plugins });
  // 来源监控的定时器：每分钟看一次有没有到点的监控对象。WATCH=0 可关掉（测试/离线时）。
  const watching = (watch && process.env.WATCH !== '0')
    ? startWatcher({
      libraryDir,
      cookieFile: path.join(privateDir, 'bili-cookies.txt'),
      xhsCookieFile: path.join(privateDir, 'xhs-cookies.txt'),
      onLog: (entry) => console.log('[watch]', JSON.stringify(entry))
    })
    : null;

  const server = http.createServer((req, res) => {
    api(req, res).then((handled) => {
      if (!handled && !res.headersSent && !res.writableEnded) serveStatic(req, res, root, plugins, pluginsDir);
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
      // 服务自己声明身份：run.bat 的「重启」靠这个文件认出本仓库的实例（见 tools/restart.mjs）。
      // 按端口一个文件，所以同库多开（历史上就发生过）也能被一次清掉。
      const pidFile = path.join(libraryDir, '.server-' + actual + '.pid');
      try {
        fs.writeFileSync(pidFile, JSON.stringify({
          pid: process.pid, port: actual, url: 'http://' + host + ':' + actual, startedAt: new Date().toISOString()
        }));
      } catch { /* 写不进去不挡启动，最多是重启时认不出来 */ }
      resolve({
        server,
        db,
        port: actual,
        url: 'http://' + host + ':' + actual,
        libraryDir,
        seedResult,
        close: () => new Promise((done) => {
          if (watching) watching.stop();
          server.close(() => {
            try { db.close(); } catch {}
            try { fs.rmSync(pidFile, { force: true }); } catch {}
            try { releaseLock(); } catch {}
            done();
          });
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
