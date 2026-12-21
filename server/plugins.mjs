// 插件：plugins/<id>/ 一个目录 = 清单 plugin.json + 入口。插件 activate(ctx) 返回声明
// （几条 HTTP 路由 + 一个界面脚本），核心据此接线；装卸插件不动核心代码。
// 全信任（ADR 0031）：插件和核心同进程同权限，所以安装前把文件清单先交给用户看一眼。
// 加载失败只进 errors、不挡启动——同 server/skills.mjs 的先例。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { pathToFileURL } from 'node:url';

/** 插件的契约版本。核心改了 ctx / 声明格式就 +1，旧插件会被拒载而不是半死不活。 */
export const PLUGIN_API_VERSION = 1;

/** 插件目录名就是插件 id。限死字符集，路由与静态路径都不可能带 ../。 */
const ID_RE = /^[a-z0-9][a-z0-9-]{0,39}$/;
const ROUTE_RE = /^(GET|POST|PUT|PATCH|DELETE|HEAD) (\/\S*)$/;
const BODY_LIMIT = 8 * 1024 * 1024;

export function sendJson(res, body, status = 200) {
  const raw = Buffer.from(JSON.stringify(body));
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': raw.length,
    'Cache-Control': 'no-cache'
  });
  res.end(raw);
}

function readJson(req, limit = BODY_LIMIT) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limit) {
        reject(new Error('请求体超过 ' + Math.round(limit / 1024 / 1024) + 'MB'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8');
      try { resolve(text ? JSON.parse(text) : {}); } catch (err) { reject(new Error('JSON 解析失败：' + err.message)); }
    });
    req.on('error', reject);
  });
}

/** 校验 plugin.json。id 必须等于目录名：两份名字不一致的插件以后一定会有人改错一边。 */
export function checkManifest(id, raw) {
  if (!ID_RE.test(String(id || ''))) return { error: '插件目录名只能是 a-z 0-9 -，不超过 40 字：' + id };
  if (!raw || typeof raw !== 'object') return { error: 'plugin.json 不是一个对象' };
  if (raw.id !== id) return { error: 'plugin.json 的 id（' + raw.id + '）必须等于目录名（' + id + '）' };
  const apiVersion = Number(raw.apiVersion);
  if (apiVersion !== PLUGIN_API_VERSION) {
    return { error: 'apiVersion 要 ' + PLUGIN_API_VERSION + '，收到 ' + raw.apiVersion };
  }
  if (!raw.main) return { error: 'plugin.json 缺少 main（入口文件）' };
  return {
    manifest: {
      id,
      name: String(raw.name || id),
      version: String(raw.version || '0.0.0'),
      main: String(raw.main),
      ui: raw.ui ? String(raw.ui) : ''
    }
  };
}

/** 安装时的相对路径校验：绝对路径、.. 、空段一律不收（这是唯一的路径穿越面）。 */
export function safeRelPath(raw) {
  const rel = String(raw || '').replace(/\\/g, '/').trim();
  if (!rel) return { error: '空路径' };
  if (rel.startsWith('/') || /^[a-zA-Z]:/.test(rel)) return { error: '不允许绝对路径：' + rel };
  const parts = rel.split('/');
  if (parts.some((s) => !s || s === '.' || s === '..')) return { error: '不允许的路径段：' + rel };
  return { rel: parts.join('/') };
}

export function createPlugins({ dir, libraryDir, privateDir }) {
  const loaded = [];
  const errors = [];
  const pluginDir = (id) => path.join(dir, id);

  async function loadOne(id) {
    const base = pluginDir(id);
    let raw;
    try {
      raw = JSON.parse(fs.readFileSync(path.join(base, 'plugin.json'), 'utf8'));
    } catch (err) {
      throw new Error(err && err.code === 'ENOENT' ? '没有 plugin.json' : 'plugin.json 读不动：' + err.message);
    }
    const checked = checkManifest(id, raw);
    if (checked.error) throw new Error(checked.error);
    const manifest = checked.manifest;
    const entry = path.resolve(base, manifest.main);
    if (!entry.startsWith(base + path.sep)) throw new Error('main 必须指向插件目录里的文件');
    const mod = await import(pathToFileURL(entry).href);
    const activate = mod.default || mod.activate;
    if (typeof activate !== 'function') throw new Error('入口要默认导出 activate(ctx)');
    // 插件数据放机器私有目录（ADR 0027）：进同步盘会和另一个写者打架。
    const dataDir = path.join(privateDir, 'plugins', id);
    fs.mkdirSync(dataDir, { recursive: true });
    const ctx = {
      id,
      dir: base,
      dataDir,
      libraryDir,
      privateDir,
      log: (...args) => console.log('[plugin:' + id + ']', ...args)
    };
    const contributed = (await activate(ctx)) || {};
    const routes = new Map();
    for (const [spec, handler] of Object.entries(contributed.routes || {})) {
      const m = ROUTE_RE.exec(String(spec).trim());
      if (!m || typeof handler !== 'function') throw new Error('路由要写成「GET /path」+ 函数，收到「' + spec + '」');
      routes.set(m[1] + ' ' + m[2], handler);
    }
    return { id, name: manifest.name, version: manifest.version, dir: base, ui: manifest.ui, routes };
  }

  async function load() {
    let names = [];
    try { names = fs.readdirSync(dir); } catch (err) { if (err.code !== 'ENOENT') throw err; }
    for (const name of names.sort()) {
      if (name.startsWith('.')) continue;
      try {
        loaded.push(await loadOne(name));
      } catch (err) {
        errors.push({ id: name, error: String((err && err.message) || err) });
        console.error('[plugin] ' + name + ' 加载失败：' + ((err && err.message) || err));
      }
    }
  }

  function list() {
    return {
      apiVersion: PLUGIN_API_VERSION,
      plugins: loaded.map((p) => ({
        id: p.id,
        name: p.name,
        version: p.version,
        dir: p.dir,
        ui: p.ui ? '/plugins/' + p.id + '/' + p.ui : '',
        routes: [...p.routes.keys()],
        dataDir: path.join(privateDir, 'plugins', p.id)
      })),
      errors
    };
  }

  /** 插件自带的前端脚本，注入 index.html 用（只在装载成功时才有）。 */
  function uiTags() {
    return loaded.filter((p) => p.ui).map((p) => '/plugins/' + p.id + '/' + p.ui);
  }

  /** /plugins/<id>/<file> → 绝对路径；不认识的 id、越界路径、目录一律 null。 */
  function resolveAsset(pathname) {
    const parts = String(pathname || '').split('/').filter(Boolean); // ['plugins', id, ...]
    if (parts[0] !== 'plugins' || parts.length < 3) return null;
    const plugin = loaded.find((p) => p.id === parts[1]);
    if (!plugin) return null;
    const rel = parts.slice(2).join('/');
    const file = path.resolve(plugin.dir, rel);
    if (!file.startsWith(plugin.dir + path.sep)) return null;
    return file;
  }

  /** 安装：先写进 .stage-*，校验通过才 rename 进 plugins/<id>/，半路失败不留半个插件。 */
  async function install(req, res) {
    const body = await readJson(req);
    const id = String(body.id || '');
    if (!ID_RE.test(id)) return sendJson(res, { error: '插件 id 只能用 a-z 0-9 -：' + id }, 400);
    if (fs.existsSync(pluginDir(id))) {
      return sendJson(res, { error: '已存在 plugins/' + id + '，先卸载再装（不覆盖手改过的文件）' }, 409);
    }
    const files = Array.isArray(body.files) ? body.files : [];
    if (!files.length) return sendJson(res, { error: '没有文件' }, 400);
    const stage = path.join(dir, '.stage-' + crypto.randomBytes(4).toString('hex'));
    try {
      fs.mkdirSync(stage, { recursive: true });
      for (const file of files) {
        const checked = safeRelPath(file && file.path);
        if (checked.error) return sendJson(res, { error: checked.error }, 400);
        const abs = path.join(stage, checked.rel);
        fs.mkdirSync(path.dirname(abs), { recursive: true });
        // shortcut: 只收 UTF-8 文本（js/json/md/css/svg），二进制资源等有人真需要再说。
        fs.writeFileSync(abs, String((file && file.content) || ''));
      }
      const raw = JSON.parse(fs.readFileSync(path.join(stage, 'plugin.json'), 'utf8'));
      const checked = checkManifest(id, raw);
      if (checked.error) return sendJson(res, { error: checked.error }, 400);
      const stageRoot = path.resolve(stage);
      for (const field of ['main', 'ui']) {
        const rawPath = checked.manifest[field];
        if (!rawPath) continue;
        const safe = safeRelPath(rawPath);
        if (safe.error) return sendJson(res, { error: field + ' 路径不合法：' + safe.error }, 400);
        if (rawPath !== safe.rel) {
          return sendJson(res, { error: field + ' 必须是规范化的相对路径（不能带首尾空格或反斜杠）：' + rawPath }, 400);
        }
        const abs = path.resolve(stageRoot, safe.rel);
        if (!abs.startsWith(stageRoot + path.sep)) {
          return sendJson(res, { error: field + ' 越出插件目录：' + rawPath }, 400);
        }
        let stat;
        try {
          stat = fs.statSync(abs);
        } catch {
          return sendJson(res, { error: '清单里的文件不存在：' + rawPath }, 400);
        }
        if (!stat.isFile()) return sendJson(res, { error: field + ' 必须指向文件：' + rawPath }, 400);
      }
      fs.renameSync(stage, pluginDir(id));
      return sendJson(res, { installed: id, restart: true }, 201);
    } finally {
      try { fs.rmSync(stage, { recursive: true, force: true }); } catch { /* 已 rename 走或清不掉都不挡 */ }
    }
  }

  /** 卸载只删代码；数据留在机器私有目录，想清自己清（同「删集合不删素材」）。 */
  function uninstall(res, id) {
    if (!ID_RE.test(id)) return sendJson(res, { error: '插件 id 不合法：' + id }, 400);
    const target = pluginDir(id);
    if (!fs.existsSync(target)) return sendJson(res, { error: '没有这个插件：' + id }, 404);
    fs.rmSync(target, { recursive: true, force: true });
    return sendJson(res, { removed: id, dataDir: path.join(privateDir, 'plugins', id), restart: true });
  }

  async function handle(req, res, p, url) {
    const method = req.method || 'GET';
    // 管理端点固定在前缀上，和插件自己的路由（/api/plugins/<id>/p/…）不重叠。
    if (p === '/api/plugins' && method === 'GET') return sendJson(res, list());
    if (p === '/api/plugins/install' && method === 'POST') return install(req, res);
    const rest = p.slice('/api/plugins/'.length).split('/');
    const id = rest[0];
    if (rest.length === 1 && method === 'DELETE') return uninstall(res, id);
    const plugin = loaded.find((x) => x.id === id);
    if (!plugin) return sendJson(res, { error: '没有这个插件：' + id }, 404);
    if (rest[1] !== 'p') return sendJson(res, { error: '插件路由要带 /p/ 前缀' }, 404);
    const sub = '/' + rest.slice(2).join('/');
    const route = plugin.routes.get(method + ' ' + sub);
    if (!route) return sendJson(res, { error: '插件 ' + id + ' 没有 ' + method + ' ' + sub }, 404);
    // 插件看到的是自己的小路由：req.url 是 /after/p 之后那一段（含查询串）。
    req.url = sub + url.search;
    try {
      await route(req, res, plugin);
    } catch (err) {
      console.error('[plugin] ' + id + ' ' + method + ' ' + sub, err);
      if (!res.headersSent) sendJson(res, { error: String((err && err.message) || err) }, 500);
    }
    return true;
  }

  return { load, list, uiTags, resolveAsset, handle };
}
