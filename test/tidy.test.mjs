// 正文整理的纯逻辑：切块、提示词、提供商选择、两种协议的响应解析。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  TIDY_SYSTEM_PROMPT, CHUNK_LIMIT, MAX_CHUNKS,
  pickProvider, splitBody, buildMessages, callChat, tidyBody
} from '../server/tidy.mjs';

test('整理规则写死在提示词里', () => {
  assert.match(TIDY_SYSTEM_PROMPT, /口播噪音/);
  assert.match(TIDY_SYSTEM_PROMPT, /Markdown/);
  assert.match(TIDY_SYSTEM_PROMPT, /不编造/);
  assert.match(TIDY_SYSTEM_PROMPT, /40%/);
  assert.equal(CHUNK_LIMIT, 12000);
  assert.equal(MAX_CHUNKS, 4);
});

test('切块：空文本、单块、按段落分块', () => {
  assert.deepEqual(splitBody(''), { chunks: [], truncated: false });
  assert.deepEqual(splitBody('  \n\n '), { chunks: [], truncated: false });

  const one = splitBody('只有一段话。');
  assert.deepEqual(one, { chunks: ['只有一段话。'], truncated: false });

  // 4 + 2 + 4 = 10 > 6，所以两段各自一块
  const two = splitBody('aaaa\n\nbbbb', { limit: 6 });
  assert.deepEqual(two.chunks, ['aaaa', 'bbbb']);
  assert.equal(two.truncated, false);
});

test('切块：超长单段硬切', () => {
  const out = splitBody('x'.repeat(25), { limit: 10 });
  assert.deepEqual(out.chunks, ['x'.repeat(10), 'x'.repeat(10), 'x'.repeat(5)]);
  assert.equal(out.truncated, false);
});

test('切块：超过块数上限时截断并标 truncated', () => {
  const text = ['aaaa', 'bbbb', 'cccc', 'dddd', 'eeee'].join('\n\n');
  const out = splitBody(text, { limit: 6, maxChunks: 2 });
  assert.equal(out.chunks.length, 2);
  assert.equal(out.truncated, true);
});

test('多块提示带「第几块」前缀，单块不带', () => {
  const multi = buildMessages('正文', 1, 3);
  assert.equal(multi[0].role, 'system');
  assert.equal(multi[0].content, TIDY_SYSTEM_PROMPT);
  assert.match(multi[1].content, /第 2\/3 部分/);
  assert.match(multi[1].content, /正文/);

  const single = buildMessages('正文', 0, 1);
  assert.equal(single[1].content, '正文');
});

test('选提供商：默认优先，跳过不完整的配置', () => {
  assert.equal(pickProvider([]), null);
  assert.equal(pickProvider([{ base_url: '', model: 'x' }]), null);
  const a = { id: 'a', base_url: 'https://a', model: 'm1' };
  const b = { id: 'b', base_url: 'https://b', model: 'm2', is_default: true };
  assert.equal(pickProvider([a, b]).id, 'b');
  assert.equal(pickProvider([a]).id, 'a');
});

function stubFetch(payload, check) {
  const prev = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    if (check) check(url, init);
    return { ok: true, status: 200, json: async () => payload, text: async () => '' };
  };
  return () => { globalThis.fetch = prev; };
}

test('openai 协议：取 choices[0].message.content，带 Bearer', async () => {
  let seen = null;
  const restore = stubFetch({ choices: [{ message: { content: '  整理结果  ' } }] }, (url, init) => { seen = { url, init }; });
  try {
    const out = await callChat({ base_url: 'https://x/', model: 'm', api_key: 'k1' }, buildMessages('原文', 0, 1));
    assert.equal(out, '整理结果');
    assert.equal(seen.url, 'https://x/chat/completions');
    assert.equal(seen.init.headers.Authorization, 'Bearer k1');
    // 网关（OpenCode Go）要求会话头，缺了直接 400 MissingSessionID
    assert.match(seen.init.headers['x-opencode-session'], /^atlas-/);
    assert.equal(JSON.parse(seen.init.body).temperature, 0);
  } finally { restore(); }
});

test('anthropic 协议：system 单独传，取 content[0].text', async () => {
  let seen = null;
  const restore = stubFetch({ content: [{ text: '整理结果' }] }, (url, init) => { seen = { url, init }; });
  try {
    const out = await callChat({ base_url: 'https://x', model: 'm', api_key: 'k2', api: 'anthropic-messages' }, buildMessages('原文', 0, 1));
    assert.equal(out, '整理结果');
    assert.equal(seen.url, 'https://x/v1/messages');
    assert.equal(seen.init.headers['x-api-key'], 'k2');
    const sent = JSON.parse(seen.init.body);
    assert.equal(sent.system, TIDY_SYSTEM_PROMPT);
    assert.equal(sent.messages.length, 1);
    assert.equal(sent.messages[0].role, 'user');
  } finally { restore(); }
});

test('调用失败与空返回都要抛错', async () => {
  const prev = globalThis.fetch;
  try {
    globalThis.fetch = async () => ({ ok: false, status: 500, text: async () => 'boom' });
    await assert.rejects(() => callChat({ base_url: 'https://x', model: 'm' }, buildMessages('原文', 0, 1)), /HTTP 500/);

    globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => ({ choices: [] }) });
    await assert.rejects(() => callChat({ base_url: 'https://x', model: 'm' }, buildMessages('原文', 0, 1)), /没有返回内容/);
  } finally { globalThis.fetch = prev; }
});

test('思考型模型把额度烧光时：空返回与半句话都不算成功', async () => {
  const prev = globalThis.fetch;
  try {
    // 真实症状：max_tokens 全被 reasoning 吃掉，content 空、finish_reason=length
    globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => ({ choices: [{ finish_reason: 'length', message: { content: '', reasoning_content: '思考…' } }] }) });
    await assert.rejects(() => callChat({ base_url: 'https://x', model: 'm' }, buildMessages('原文', 0, 1)), /没有返回内容/);

    globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => ({ choices: [{ finish_reason: 'length', message: { content: '半句话' } }] }) });
    await assert.rejects(() => callChat({ base_url: 'https://x', model: 'm' }, buildMessages('原文', 0, 1)), /截断/);

    const sent = [];
    globalThis.fetch = async (url, init) => {
      sent.push(JSON.parse(init.body).max_tokens);
      return { ok: true, status: 200, json: async () => ({ choices: [{ finish_reason: 'stop', message: { content: '好' } }] }) };
    };
    assert.equal(await callChat({ base_url: 'https://x', model: 'm' }, buildMessages('原文', 0, 1)), '好');
    assert.ok(sent[0] >= 16000, '默认额度要留够正文，不能全被 reasoning 吃掉');
  } finally { globalThis.fetch = prev; }
});

test('整篇整理：多块按顺序拼接，超上限时附截断说明', async () => {
  const prev = globalThis.fetch;
  const prompts = [];
  globalThis.fetch = async (url, init) => {
    prompts.push(JSON.parse(init.body).messages[1].content);
    const n = prompts.length;
    return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: '## 第 ' + n + ' 块' } }] }) };
  };
  try {
    const provider = { base_url: 'https://x', model: 'm' };
    const small = await tidyBody('aaaa\n\nbbbb', provider, { limit: 6 });
    assert.equal(small.chunks, 2);
    assert.equal(small.truncated, false);
    assert.equal(small.bodyClean, '## 第 1 块\n\n## 第 2 块');
    assert.match(prompts[0], /第 1\/2 部分/);

    const long = await tidyBody(['aaaa', 'bbbb', 'cccc', 'dddd', 'eeee'].join('\n\n'), provider, { limit: 6, maxChunks: 2 });
    assert.equal(long.chunks, 2);
    assert.equal(long.truncated, true);
    assert.match(long.bodyClean, /原文过长/);
  } finally { globalThis.fetch = prev; }
});
