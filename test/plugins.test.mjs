// 插件系统：清单校验、安装路径校验、加载失败不挡启动、路由分发、静态、注入、装卸。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startServer } from '../server/index.mjs';
import { checkManifest, safeRelPath, PLUGIN_API_VERSION } from '../server/plugins.mjs';

const write = (file, text) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
};

test('插件清单：id 必须等于目录名、apiVersion 必须匹配、main 必填', () => {
  const ok = checkManifest('good', { id: 'good', apiVersion: PLUGIN_API_VERSION, main: 'index.mjs', name: '好插件' });
  assert.equal(ok.manifest.name, '好插件');
  assert.equal(ok.manifest.version, '0.0.0');

  assert.match(checkManifest('good', { id: 'other', apiVersion: 1, main: 'x.mjs' }).error, /必须等于目录名/);
  assert.match(checkManifest('good', { id: 'good', apiVersion: 99, main: 'x.mjs' }).error, /apiVersion/);
  assert.match(checkManifest('good', { id: 'good', apiVersion: 1 }).error, /缺少 main/);
  assert.match(checkManifest('Bad_ID', { id: 'Bad_ID', apiVersion: 1, main: 'x' }).error, /目录名/);
  assert.match(checkManifest('x', null).error, /不是一个对象/);
});

test('安装路径：绝对路径、.. 、空段一律不收', () => {
  assert.equal(safeRelPath('index.mjs').rel, 'index.mjs');
  assert.equal(safeRelPath('ui\\table.js').rel, 'ui/table.js');
  assert.match(safeRelPath('../evil.mjs').error, /路径段/);
  assert.match(safeRelPath('ui/../../evil.mjs').error, /路径段/);
  assert.match(safeRelPath('/etc/passwd').error, /绝对路径/);
  assert.match(safeRelPath('C:/x.mjs').error, /绝对路径/);
  assert.match(safeRelPath('').error, /空路径/);
  assert.match(safeRelPath('ui//x.mjs').error, /路径段/);
});

test('插件：加载失败只报错不挡启动，路由/静态/注入/装卸都通', async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-plugins-'));
  const pluginsDir = path.join(tmp, 'plugins');
  const libraryDir = path.join(tmp, 'library');
  const privateDir = path.join(tmp, 'private');

  write(path.join(pluginsDir, 'good', 'plugin.json'), JSON.stringify({
    id: 'good', name: '好插件', version: '1.2.0', apiVersion: PLUGIN_API_VERSION, main: 'index.mjs', ui: 'ui.js'
  }));
  write(path.join(pluginsDir, 'good', 'ui.js'), '// 面板');
  write(path.join(pluginsDir, 'good', 'index.mjs'), `
export default function activate(ctx) {
  return {
    routes: {
      'GET /ping': (req, res) => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ id: ctx.id, url: req.url, dataDir: ctx.dataDir }));
      },
      'GET /boom': () => { throw new Error('炸了'); }
    }
  };
}
`);
  // 坏插件：apiVersion 不匹配，应该只进 errors。
  write(path.join(pluginsDir, 'broken', 'plugin.json'), JSON.stringify({
    id: 'broken', apiVersion: 99, main: 'index.mjs'
  }));

  const app = await startServer({ port: 0, root: process.cwd(), libraryDir, privateDir, pluginsDir, seed: false, watch: false });
  t.after(async () => {
    await app.close();
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5 });
  });
  const call = async (p, init) => {
    const r = await fetch(app.url + p, init);
    const type = r.headers.get('content-type') || '';
    const text = await r.text();
    let json = null;
    if (type.includes('json')) {
      try { json = JSON.parse(text); } catch { json = null; }
    }
    return { status: r.status, type, text, json };
  };

  // 启动成功本身就是断言：坏插件没把服务带走。
  const list = await call('/api/plugins');
  assert.equal(list.json.apiVersion, PLUGIN_API_VERSION);
  assert.deepEqual(list.json.plugins.map((p) => p.id), ['good']);
  assert.equal(list.json.plugins[0].ui, '/plugins/good/ui.js');
  assert.deepEqual(list.json.plugins[0].routes, ['GET /ping', 'GET /boom']);
  assert.deepEqual(list.json.errors.map((e) => e.id), ['broken']);
  assert.match(list.json.errors[0].error, /apiVersion/);

  // 插件看到的是自己的小路由（含查询串）。
  const ping = await call('/api/plugins/good/p/ping?x=1');
  assert.equal(ping.status, 200);
  assert.equal(ping.json.url, '/ping?x=1');
  assert.equal(ping.json.id, 'good');
  assert.equal(ping.json.dataDir, path.join(privateDir, 'plugins', 'good'));

  // 插件抛错 → 500 JSON，不影响别的请求。
  const boom = await call('/api/plugins/good/p/boom');
  assert.equal(boom.status, 500);
  assert.match(boom.json.error, /炸了/);
  assert.equal((await call('/api/plugins/good/p/ping')).status, 200);

  assert.equal((await call('/api/plugins/good/p/nope')).status, 404);
  assert.equal((await call('/api/plugins/ghost/p/x')).status, 404);
  assert.equal((await call('/api/plugins/good/x')).status, 404);

  // 插件自带的前端脚本从插件目录出；穿越路径一律 404。
  const ui = await call('/plugins/good/ui.js');
  assert.equal(ui.status, 200);
  assert.match(ui.type, /javascript/);
  assert.equal(ui.text, '// 面板');
  assert.equal((await call('/plugins/good/%2e%2e%2f%2e%2e%2fpackage.json')).status, 404);

  // index.html 注入插件脚本；别的页面不动。
  const home = await call('/');
  assert.match(home.text, /<script src="\/plugins\/good\/ui\.js"><\/script>/);

  // 安装：路径穿越被拒、已存在被拒、正常包落盘。
  const bad = await call('/api/plugins/install', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id: 'fresh', files: [{ path: '../evil.mjs', content: 'x' }] })
  });
  assert.equal(bad.status, 400);
  assert.equal(fs.existsSync(path.join(pluginsDir, 'evil.mjs')), false);

  const dup = await call('/api/plugins/install', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id: 'good', files: [{ path: 'plugin.json', content: '{}' }] })
  });
  assert.equal(dup.status, 409);

  const install = await call('/api/plugins/install', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      id: 'fresh',
      files: [
        { path: 'plugin.json', content: JSON.stringify({ id: 'fresh', apiVersion: 1, main: 'index.mjs' }) },
        { path: 'index.mjs', content: 'export default function activate() { return {}; }' }
      ]
    })
  });
  assert.equal(install.status, 201);
  assert.equal(install.json.restart, true);
  assert.equal(fs.existsSync(path.join(pluginsDir, 'fresh', 'index.mjs')), true);

  // 卸载只删代码，数据留着；运行中的路由还在（重启才生效）。
  const dataDir = path.join(privateDir, 'plugins', 'good');
  assert.equal(fs.existsSync(dataDir), true);
  const del = await call('/api/plugins/good', { method: 'DELETE' });
  assert.equal(del.status, 200);
  assert.equal(del.json.dataDir, dataDir);
  assert.equal(fs.existsSync(path.join(pluginsDir, 'good')), false);
  assert.equal(fs.existsSync(dataDir), true);
  assert.equal((await call('/api/plugins/good/p/ping')).status, 200);
});
