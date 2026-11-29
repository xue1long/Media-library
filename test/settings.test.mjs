// 设置：LLM 提供商读写、密钥打码与合并、默认唯一、测试连接失败路径。
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { startServer } from '../server/index.mjs';

let tmp;
let app;
let library;

const api = (p, init) => fetch('http://127.0.0.1:' + app.port + p, init);
const json = async (p, init) => {
  const r = await api(p, init);
  return { status: r.status, body: await r.json() };
};
const putProviders = (providers) => json('/api/settings/llm', {
  method: 'PUT',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ providers })
});

before(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-settings-'));
  library = path.join(tmp, 'library');
  app = await startServer({ port: 0, libraryDir: library, eagleDir: path.join(tmp, 'eagle'), seed: false, root: process.cwd() });
});

after(async () => {
  if (app) await app.close();
  if (tmp) fs.rmSync(tmp, { recursive: true, force: true });
});

test('初始为空', async () => {
  const { status, body } = await json('/api/settings/llm');
  assert.equal(status, 200);
  assert.deepEqual(body.providers, []);
});

test('保存后返回打码视图，默认只允许一个', async () => {
  const { status, body } = await putProviders([
    { name: 'DeepSeek', base_url: 'https://api.deepseek.com/v1', api_key: 'sk-test-1234', model: 'deepseek-chat', is_default: true },
    { name: 'Ollama', base_url: 'http://127.0.0.1:11434/v1', api_key: 'ollama', model: 'qwen2.5vl', supports_vision: true, is_default: true }
  ]);
  assert.equal(status, 200);
  assert.equal(body.providers.length, 2);
  const first = body.providers[0];
  assert.equal(first.api_key, undefined, '不能回传明文 key');
  assert.equal(first.has_key, true);
  assert.equal(first.key_hint, '1234');
  assert.equal(body.providers.filter((p) => p.is_default).length, 1);
  assert.equal(body.providers[0].is_default, true);
});

test('不带 api_key 的保存沿用旧 key', async () => {
  const { body: before } = await json('/api/settings/llm');
  const id = before.providers[0].id;
  const { body } = await putProviders([{ id, name: 'DeepSeek 改名', base_url: before.providers[0].base_url, model: 'deepseek-chat' }]);
  assert.equal(body.providers[0].name, 'DeepSeek 改名');
  assert.equal(body.providers[0].has_key, true);
  // 直接查库确认真 key 还在
  const db = new DatabaseSync(path.join(library, 'atlas.sqlite'), { readOnly: true });
  const row = db.prepare("SELECT value FROM meta WHERE key='llm_providers'").get();
  db.close();
  const stored = JSON.parse(row.value).providers[0];
  assert.equal(stored.api_key, 'sk-test-1234');
});

test('测试连接：缺 Base URL 拒绝，连不上返回 ok=false', async () => {
  const missing = await json('/api/settings/llm/test', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: 'x' })
  });
  assert.equal(missing.status, 400);
  assert.equal(missing.body.ok, false);

  const bad = await json('/api/settings/llm/test', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ base_url: 'http://127.0.0.1:9/v1', api_key: 'k', model: 'x' })
  });
  assert.equal(bad.status, 200);
  assert.equal(bad.body.ok, false);
  assert.ok(String(bad.body.error || '').length > 0);
});

test('预置提供商：至少含 DeepSeek 与自定义，且都带 base_url', async () => {
  const { status, body } = await json('/api/settings/llm/presets');
  assert.equal(status, 200);
  const ids = body.presets.map((p) => p.id);
  assert.ok(ids.includes('deepseek'));
  assert.ok(ids.includes('ollama'));
  assert.ok(ids.includes('custom'));
  for (const p of body.presets) assert.equal(typeof p.base_url, 'string');

  // 从 DSH 内置目录抄来的两个：OpenCode Go（OpenAI 兼容）与 MiniMax（Anthropic Messages）
  const go = body.presets.find((p) => p.id === 'opencode-go');
  assert.equal(go.api, 'openai-completions');
  assert.ok(go.models.length > 5);
  assert.ok(go.models.includes('kimi-k3'));

  const mm = body.presets.find((p) => p.id === 'minimax');
  assert.equal(mm.api, 'anthropic-messages');
  assert.ok(mm.models.includes('MiniMax-M3'));
  assert.equal(mm.supports_vision, true);

  const mmCn = body.presets.find((p) => p.id === 'minimax-cn');
  assert.ok(mmCn.base_url.includes('api.minimaxi.com'));
});

test('拉取模型：代理请求 /v1/models，去重排序', async () => {
  const stub = http.createServer((req, res) => {
    if (req.url === '/v1/models') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ data: [{ id: 'm-b' }, { id: 'm-a' }, { id: 'm-a' }] }));
    }
    res.writeHead(404).end('{}');
  });
  await new Promise((r) => stub.listen(0, '127.0.0.1', r));
  const port = stub.address().port;
  try {
    const { status, body } = await json('/api/settings/llm/models', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ base_url: 'http://127.0.0.1:' + port + '/v1', api_key: 'k' })
    });
    assert.equal(status, 200);
    assert.equal(body.ok, true);
    assert.deepEqual(body.models, ['m-a', 'm-b']);
  } finally {
    await new Promise((r) => stub.close(r));
  }
});
