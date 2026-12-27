import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startServer } from '../server/index.mjs';
import { META_FILE, TEXT_FILES } from '../server/assetdir.mjs';
import { PLUGIN_API_VERSION } from '../server/plugins.mjs';

async function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-static-'));
  const libraryDir = path.join(root, 'library');
  const pluginsDir = path.join(root, 'extensions');
  const plugin = path.join(pluginsDir, 'demo');
  fs.mkdirSync(plugin, { recursive: true });
  fs.writeFileSync(path.join(plugin, 'plugin.json'), JSON.stringify({
    id: 'demo', name: 'Demo', apiVersion: PLUGIN_API_VERSION, main: 'index.mjs', ui: 'ui.js'
  }));
  fs.writeFileSync(path.join(plugin, 'index.mjs'), 'export default function activate() {}');
  fs.writeFileSync(path.join(plugin, 'ui.js'), '// demo');
  fs.writeFileSync(path.join(root, 'index.html'), '<body></body>');
  const app = await startServer({
    root, libraryDir, pluginsDir, privateDir: path.join(root, 'private'),
    host: '127.0.0.1', port: 0, seed: false, watch: false
  });
  t.after(async () => {
    await app.close();
    fs.rmSync(root, { recursive: true, force: true });
  });
  return { root, plugin, request: (url, options) => fetch(app.url + url, options) };
}

test('上传保留名时原件、元数据和长文本各自独立，重建索引后仍可预览和下载', async (t) => {
  const { request } = await fixture(t);
  const names = [META_FILE, 'METADATA.JSON', ...Object.values(TEXT_FILES), 'thumb.webp', 'thumb.001.webp'];
  const originals = [];
  for (const name of names) {
    const body = Buffer.from('原始内容 ' + name);
    const upload = await request('/api/assets?name=' + encodeURIComponent(name), { method: 'POST', body });
    assert.equal(upload.status, 201);
    const { id, origin } = await upload.json();
    assert.equal(origin.originalName, name);
    assert.notEqual(origin.file.toLowerCase(), name.toLowerCase());
    const patch = await request('/api/assets/' + id, {
      method: 'PATCH', body: JSON.stringify({ desc: '新描述', body: '新正文', prompt: '新提示词' })
    });
    assert.equal(patch.status, 200);
    originals.push({ id, name, body });
  }
  assert.equal((await request('/api/reindex', { method: 'POST' })).status, 200);
  for (const { id, name, body } of originals) {
    const preview = await request('/api/file/' + id);
    assert.equal(preview.status, 200);
    if (name.endsWith('.webp')) assert.equal(preview.headers.get('content-type'), 'image/webp');
    assert.deepEqual(Buffer.from(await preview.arrayBuffer()), body);
    const download = await request('/api/file/' + id + '?download');
    assert.equal(download.headers.get('content-disposition'), 'attachment; filename="' + name + '"');
    assert.deepEqual(Buffer.from(await download.arrayBuffer()), body);
  }
});

test('静态资源白名单以解析后的目录为准，插件界面正常加载', async (t) => {
  const { root, request } = await fixture(t);
  fs.mkdirSync(path.join(root, 'assets'));
  fs.writeFileSync(path.join(root, 'assets', 'demo.txt'), 'demo');
  fs.writeFileSync(path.join(root, 'private', 'fixture.txt'), 'private');
  assert.equal(await (await request('/assets/demo.txt')).text(), 'demo');
  assert.match(await (await request('/')).text(), /\/plugins\/demo\/ui\.js/);
  assert.equal(await (await request('/plugins/demo/ui.js')).text(), '// demo');
  for (const url of ['/assets/..%2Fprivate/fixture.txt', '/assets/..%5Cprivate/fixture.txt',
    '/plugins/demo/..%2F..%2Fprivate/fixture.txt']) {
    assert.ok([403, 404].includes((await request(url)).status), url);
  }
});

test('静态目录、插件和入口文件的链接不能指向白名单外', async (t) => {
  const { root, plugin, request } = await fixture(t);
  const privateDir = path.join(root, 'private');
  fs.writeFileSync(path.join(privateDir, 'fixture.txt'), 'private');
  fs.mkdirSync(path.join(root, 'js'));
  const type = process.platform === 'win32' ? 'junction' : 'dir';
  fs.symlinkSync(privateDir, path.join(root, 'assets'), type);
  fs.symlinkSync(privateDir, path.join(root, 'js', 'nested'), type);
  fs.symlinkSync(privateDir, path.join(plugin, 'nested'), type);
  for (const url of ['/assets/fixture.txt', '/js/nested/fixture.txt', '/plugins/demo/nested/fixture.txt']) {
    assert.ok([403, 404].includes((await request(url)).status), url);
  }
  try {
    fs.symlinkSync(path.join(privateDir, 'fixture.txt'), path.join(root, 'asset-detail.html'), 'file');
  } catch (err) {
    if (err.code !== 'EPERM') throw err;
    t.diagnostic('当前系统无文件符号链接权限，已验证目录链接');
    return;
  }
  assert.ok([403, 404].includes((await request('/asset-detail.html')).status));
});
