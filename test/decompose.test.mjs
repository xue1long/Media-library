// 提示词拆解：独立链路（框架来自 kind=decompose 的技能）、落 promptDecomposed、原文不动。
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DECOMPOSE_CONTRACT, buildDecomposeSystem, decomposePrompt, PROMPT_LIMIT } from '../server/decompose.mjs';
import { startServer } from '../server/index.mjs';

const FRAMEWORK = '- ① 主体 ② 动作 ③ 环境 ④ 镜头 ⑤ 光线 ⑥ 风格 ⑦ 参数\n- 构图五法：三分法 / 框架式 / 留白 / 引导线 / 对称';
const SKILL_FILE = '---\nname: 提示词拆解\nkind: decompose\ndescription: 七段式\n---\n' + FRAMEWORK + '\n';

let tmp;
let app;
let skillDir;

const api = (p, init) => fetch('http://127.0.0.1:' + app.port + p, init);
const json = async (p, init) => {
  const r = await api(p, init);
  return { status: r.status, body: await r.json() };
};

test('拆解提示词：框架在前、契约在后，只发一条 user 消息', () => {
  const skill = { rules: FRAMEWORK };
  const sys = buildDecomposeSystem(skill);
  assert.ok(sys.startsWith(FRAMEWORK), '技能正文是框架，排在最前');
  assert.ok(sys.includes(DECOMPOSE_CONTRACT), '输出契约跟在框架后面');
  assert.match(sys, /缺的段也要出现/);
  assert.match(sys, /不生成新提示词/);
  assert.throws(() => buildDecomposeSystem(null), /缺少框架正文/);
  assert.throws(() => buildDecomposeSystem({ rules: '  ' }), /缺少框架正文/);
});

test('拆解提示词：空提示词与超长提示词直接抛错，不打模型', async () => {
  const prev = globalThis.fetch;
  let called = 0;
  globalThis.fetch = async () => { called += 1; throw new Error('不该被调用'); };
  try {
    const provider = { base_url: 'https://x', model: 'm' };
    await assert.rejects(() => decomposePrompt('  ', provider, 'SYS'), /提示词是空的/);
    await assert.rejects(() => decomposePrompt('x'.repeat(PROMPT_LIMIT + 1), provider, 'SYS'), /超过/);
    await assert.rejects(() => decomposePrompt('a cat', provider, ''), /缺少拆解系统提示词/);
    assert.equal(called, 0);
  } finally {
    globalThis.fetch = prev;
  }
});

test('拆解提示词：返回模型原文，system 用传进来的框架 + 契约', async () => {
  const prev = globalThis.fetch;
  let asked = null;
  globalThis.fetch = async (url, init) => {
    asked = JSON.parse(init.body);
    return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: '## ① 主体\n一只猫' } }] }) };
  };
  try {
    const out = await decomposePrompt('a cat, --ar 3:2', { base_url: 'https://x', model: 'm' }, 'SYS');
    assert.equal(out.decomposed, '## ① 主体\n一只猫');
    assert.equal(asked.messages[0].content, 'SYS');
    assert.equal(asked.messages[1].content, 'a cat, --ar 3:2');
  } finally {
    globalThis.fetch = prev;
  }
});

before(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-decompose-'));
  skillDir = path.join(tmp, 'skill');
  fs.mkdirSync(skillDir);
  fs.writeFileSync(path.join(skillDir, '提示词拆解.md'), SKILL_FILE);
  fs.writeFileSync(path.join(skillDir, '教程步骤化.md'), '---\nname: 教程步骤化\n---\n- 步骤化');
  app = await startServer({
    port: 0,
    libraryDir: path.join(tmp, 'library'),
    eagleDir: path.join(tmp, 'eagle'),
    skillsDir: skillDir,
    seed: false,
    root: process.cwd()
  });
});

after(async () => {
  if (app) await app.close();
  if (tmp) fs.rmSync(tmp, { recursive: true, force: true });
});

/** 造一条带提示词（不带正文）的素材，落在指定集合里。 */
async function assetWithPrompt(collection, prompt) {
  const up = await fetch('http://127.0.0.1:' + app.port + '/api/assets?name=shot.txt&collection=' + encodeURIComponent(collection), {
    method: 'POST',
    body: '图片占位内容'
  });
  assert.equal(up.status, 201);
  const asset = await up.json();
  await json('/api/assets/' + asset.id, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ prompt })
  });
  return asset;
}

async function bindDecompose(collection, skill) {
  return json('/api/skills', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ collection, skill, kind: 'decompose' })
  });
}

async function withProvider(fn, reply) {
  await json('/api/settings/llm', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ providers: [{ name: '假提供商', base_url: 'https://fake.llm', model: 'fake-model', api_key: 'k' }] })
  });
  const realFetch = globalThis.fetch;
  const asked = [];
  globalThis.fetch = async (url, init) => {
    if (String(url).startsWith('https://fake.llm')) {
      asked.push(JSON.parse(init.body));
      return new Response(JSON.stringify({ choices: [{ message: { content: reply || '## ① 主体\n一只猫\n\n- **中文速读**：一只猫' } }] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      });
    }
    return realFetch(url, init);
  };
  try {
    return await fn(asked);
  } finally {
    globalThis.fetch = realFetch;
  }
}

test('拆解：没绑拆解技能时 400，且不落任何字段', async () => {
  await json('/api/collections', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'MJ 社区样本' })
  });
  const asset = await assetWithPrompt('MJ 社区样本', 'a cat, --ar 3:2');

  const res = await api('/api/assets/' + asset.id + '/decompose', { method: 'POST' });
  assert.equal(res.status, 400);
  assert.match((await res.json()).error, /还没有绑定拆解技能/);

  const after = await json('/api/assets/' + asset.id);
  assert.equal(after.body.promptDecomposed, null);
  assert.equal(after.body.prompt, 'a cat, --ar 3:2');
});

test('拆解：绑了技能后跑通，写 promptDecomposed、原文不动、用拆解技能的框架', async () => {
  const boot = await json('/api/bootstrap');
  const asset = boot.body.assets.find((a) => a.collection === 'MJ 社区样本');
  assert.equal((await bindDecompose('MJ 社区样本', '提示词拆解')).status, 200);

  await withProvider(async (asked) => {
    const res = await api('/api/assets/' + asset.id + '/decompose', { method: 'POST' });
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.match(data.promptDecomposed, /① 主体/);
    assert.equal(data.skillName, '提示词拆解');
    assert.match(asked[0].messages[0].content, /构图五法/, '框架来自技能正文');
    assert.match(asked[0].messages[0].content, /输出契约/);
    assert.ok(!/口播噪音/.test(asked[0].messages[0].content), '正文整理的基础规则不参与');
    assert.equal(asked[0].messages[1].content, 'a cat, --ar 3:2');
  });

  const after = await json('/api/assets/' + asset.id);
  assert.match(after.body.promptDecomposed, /① 主体/);
  assert.equal(after.body.prompt, 'a cat, --ar 3:2', '拆解不覆盖提示词原文');
});

test('拆解：没有提示词（含只有空白的提示词）400；技能文件被删后提示重新绑定', async () => {
  const boot = await json('/api/bootstrap');
  const asset = boot.body.assets.find((a) => a.collection === 'MJ 社区样本');
  const patchPrompt = (prompt) => json('/api/assets/' + asset.id, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ prompt })
  });

  await patchPrompt('');
  const noPrompt = await api('/api/assets/' + asset.id + '/decompose', { method: 'POST' });
  assert.equal(noPrompt.status, 400);
  assert.match((await noPrompt.json()).error, /没有提示词/);

  // 空白提示词也是 400，不能落进 502「拆解失败」冒充模型故障
  await patchPrompt('   ');
  const blank = await api('/api/assets/' + asset.id + '/decompose', { method: 'POST' });
  assert.equal(blank.status, 400);
  assert.match((await blank.json()).error, /提示词是空的/);

  await patchPrompt('a cat');
  fs.rmSync(path.join(skillDir, '提示词拆解.md'));
  const gone = await api('/api/assets/' + asset.id + '/decompose', { method: 'POST' });
  assert.equal(gone.status, 400);
  assert.match((await gone.json()).error, /已不存在/);
});

test('拆解：模型失败 502，prompt / promptDecomposed 都不改', async () => {
  // 上一个用例删掉了技能文件：恢复并重绑，这个用例才测得到 502 而不是 400。
  fs.writeFileSync(path.join(skillDir, '提示词拆解.md'), SKILL_FILE);
  assert.equal((await bindDecompose('MJ 社区样本', '提示词拆解')).status, 200);

  const boot = await json('/api/bootstrap');
  const asset = boot.body.assets.find((a) => a.collection === 'MJ 社区样本');
  const before = (await json('/api/assets/' + asset.id)).body;

  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    if (String(url).startsWith('https://fake.llm')) {
      return new Response('boom', { status: 500, headers: { 'Content-Type': 'text/plain' } });
    }
    return realFetch(url, init);
  };
  try {
    const res = await api('/api/assets/' + asset.id + '/decompose', { method: 'POST' });
    assert.equal(res.status, 502);
    assert.match((await res.json()).error, /拆解失败/);
  } finally {
    globalThis.fetch = realFetch;
  }

  const after = (await json('/api/assets/' + asset.id)).body;
  assert.equal(after.promptDecomposed, before.promptDecomposed);
  assert.equal(after.prompt, before.prompt);
});
