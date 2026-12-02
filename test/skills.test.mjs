// 技能：front matter 解析、坏文件跳过、追加提示词、按集合绑定（GET/PUT /api/skills）。
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseSkill, listSkills, findSkill } from '../server/skills.mjs';
import { TIDY_SYSTEM_PROMPT, buildMessages, systemPromptFor } from '../server/tidy.mjs';
import { startServer } from '../server/index.mjs';

const GOOD = '---\nname: 教程步骤化\ndescription: 教程类转录\n---\n\n- 把操作抽成有序步骤\n';

let tmp;
let app;
let skillDir;

const api = (p, init) => fetch('http://127.0.0.1:' + app.port + p, init);
const json = async (p, init) => {
  const r = await api(p, init);
  return { status: r.status, body: await r.json() };
};
const bind = (collection, skill, kind) => json('/api/skills', {
  method: 'PUT',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ collection, skill, kind })
});
const post = (p, body) => json(p, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body)
});

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-skill-'));
}

test('解析技能：name / description / 规则正文', () => {
  const out = parseSkill(GOOD, '教程步骤化');
  assert.equal(out.error, undefined);
  assert.deepEqual(out.skill, {
    id: '教程步骤化',
    name: '教程步骤化',
    kind: 'tidy',
    description: '教程类转录',
    rules: '- 把操作抽成有序步骤'
  });
});

test('解析技能：kind 分两类，未知值报错而不是当成 tidy', () => {
  assert.equal(parseSkill(GOOD, 'x').skill.kind, 'tidy', '缺省是整理技能');
  const dec = parseSkill('---\nname: 拆解\nkind: decompose\n---\n七段', 'x');
  assert.equal(dec.skill.kind, 'decompose');
  assert.match(parseSkill('---\nname: 怪\nkind: whatever\n---\n规则', 'x').error, /kind/);
});

test('解析技能：description 可以省', () => {
  const out = parseSkill('---\nname: 只要名字\n---\n规则一', 'x');
  assert.equal(out.error, undefined);
  assert.equal(out.skill.description, '');
  assert.equal(out.skill.rules, '规则一');
});

test('解析技能：坏 YAML / 缺 name / 缺 front matter / 没正文 都返回 error 而不抛错', () => {
  assert.match(parseSkill('---\nname: "未闭合\n---\n规则', 'x').error, /解析失败/);
  assert.match(parseSkill('---\ndescription: 没名字\n---\n规则', 'x').error, /name/);
  assert.match(parseSkill('没有 front matter 的正文', 'x').error, /front matter/);
  assert.match(parseSkill('---\nname: 空规则\n---\n\n', 'x').error, /没有规则正文/);
});

test('扫目录：忽略点开头与非 .md，坏文件进 errors 不挡其余技能', () => {
  const dir = tempDir();
  try {
    fs.writeFileSync(path.join(dir, 'ok.md'), GOOD);
    fs.writeFileSync(path.join(dir, '坏.md'), '---\nname: [\n---\n规则');
    fs.writeFileSync(path.join(dir, 'notes.txt'), '不是技能');
    fs.writeFileSync(path.join(dir, '.hidden.md'), GOOD);
    const out = listSkills(dir);
    assert.deepEqual(out.skills.map((s) => s.id), ['ok']);
    assert.equal(out.errors.length, 1);
    assert.equal(out.errors[0].file, '坏.md');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('目录不存在 = 没有技能，不炸', () => {
  const out = listSkills(path.join(os.tmpdir(), 'atlas-no-such-skill-dir'));
  assert.deepEqual(out, { skills: [], errors: [] });
});

test('按 id 找技能：命中 / 未绑定 / 绑定指向已删技能', () => {
  const dir = tempDir();
  try {
    fs.writeFileSync(path.join(dir, 'ok.md'), GOOD);
    assert.equal(findSkill(dir, 'ok').name, '教程步骤化');
    assert.equal(findSkill(dir, ''), null, '未绑定回退基础规则');
    assert.equal(findSkill(dir, '已经删掉的技能'), null, '绑定的文件没了也回退');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('技能是追加：基础规则在前，冲突时以基础规则为准', () => {
  const skill = parseSkill(GOOD, 'x').skill;
  const sys = systemPromptFor(skill);
  assert.ok(sys.startsWith(TIDY_SYSTEM_PROMPT));
  assert.match(sys, /本次额外要求/);
  assert.match(sys, /以.面的规则为准/);
  assert.match(sys, /- 把操作抽成有序步骤/);
  assert.equal(systemPromptFor(null), TIDY_SYSTEM_PROMPT, '没有技能就和以前完全一样');
  assert.equal(buildMessages('正文', 0, 1, sys)[0].content, sys, 'system 提示词要用追加后的那份');
});

before(async () => {
  tmp = tempDir();
  skillDir = path.join(tmp, 'skill');
  fs.mkdirSync(skillDir);
  fs.writeFileSync(path.join(skillDir, '教程步骤化.md'), GOOD);
  fs.writeFileSync(path.join(skillDir, '提示词拆解.md'), '---\nname: 提示词拆解\nkind: decompose\n---\n七段拆解框架');
  fs.writeFileSync(path.join(skillDir, '坏掉.md'), '---\nname: [\n---\n规则');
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

test('GET /api/skills：技能清单（含类别）、坏文件错误、集合绑定', async () => {
  const { status, body } = await json('/api/skills');
  assert.equal(status, 200);
  assert.deepEqual(body.skills.map((s) => s.id), ['提示词拆解', '教程步骤化']);
  assert.deepEqual(body.skills.map((s) => s.kind), ['decompose', 'tidy']);
  assert.equal(body.errors.length, 1);
  assert.match(body.errors[0].file, /坏掉\.md/);
  assert.ok(Array.isArray(body.collections));
});

test('PUT 绑定：整理技能 → 集合，再解绑', async () => {
  assert.equal((await post('/api/collections', { name: '视频转录' })).status, 201);

  const on = await bind('视频转录', '教程步骤化', 'tidy');
  assert.equal(on.status, 200);
  assert.equal(on.body.skill, '教程步骤化');
  assert.equal(on.body.kind, 'tidy');
  assert.equal(on.body.collections.find((c) => c.name === '视频转录').tidySkill, '教程步骤化');
  assert.ok((await json('/api/bootstrap')).body.collections.find((c) => c.name === '视频转录').tidySkill === '教程步骤化');

  const off = await bind('视频转录', '', 'tidy');
  assert.equal(off.status, 200);
  assert.equal(off.body.collections.find((c) => c.name === '视频转录').tidySkill, '');
});

test('PUT 绑定：kind 缺省按 tidy，技能类别必须对得上', async () => {
  const dec = await bind('视频转录', '提示词拆解', 'decompose');
  assert.equal(dec.status, 200);
  assert.equal(dec.body.collections.find((c) => c.name === '视频转录').decomposeSkill, '提示词拆解');
  assert.equal(dec.body.collections.find((c) => c.name === '视频转录').tidySkill, '', '两份绑定互不覆盖');

  const wrong = await bind('视频转录', '提示词拆解', 'tidy');
  assert.equal(wrong.status, 400, '拆解技能不能绑到整理位');
  assert.match(wrong.body.error, /类技能/);

  const wrongBack = await bind('视频转录', '教程步骤化', 'decompose');
  assert.equal(wrongBack.status, 400, '整理技能不能绑到拆解位');

  const badKind = await bind('视频转录', '教程步骤化', 'whatever');
  assert.equal(badKind.status, 400);
  assert.match(badKind.body.error, /kind/);
});

test('PUT 绑定：技能不存在 400，集合不存在 404', async () => {
  const noSkill = await bind('视频转录', '没有这个技能');
  assert.equal(noSkill.status, 400);
  assert.match(noSkill.body.error, /技能不存在/);

  const noCollection = await bind('不存在的集合', '教程步骤化');
  assert.equal(noCollection.status, 404);
  assert.match(noCollection.body.error, /集合不存在/);
});

/** 造一条带正文的素材，落在指定集合里。 */
async function assetWithBody(collection, text) {
  const up = await fetch('http://127.0.0.1:' + app.port + '/api/assets?name=transcript.txt&collection=' + encodeURIComponent(collection), {
    method: 'POST',
    body: '转码后的文件内容'
  });
  assert.equal(up.status, 201);
  const asset = await up.json();
  await json('/api/assets/' + asset.id, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ body: text })
  });
  return asset;
}

/** 假提供商：记录发给模型的 system 提示词，本机接口照常走真 fetch。 */
async function withFakeProvider(fn) {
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
      return new Response(JSON.stringify({ choices: [{ message: { content: '## 整理好了' } }] }), {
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

test('整理用哪个技能：不带 skill 走集合绑定，带 skill="" 走基础规则', async () => {
  const asset = await assetWithBody('视频转录', '先打开设置，然后选技能。');
  await bind('视频转录', '教程步骤化');

  await withFakeProvider(async (asked) => {
    // 不带 body：用集合绑定的技能
    const bound = await api('/api/assets/' + asset.id + '/tidy', { method: 'POST' });
    assert.equal(bound.status, 200);
    assert.equal((await bound.json()).skillName, '教程步骤化');
    assert.match(asked[0].messages[0].content, /- 把操作抽成有序步骤/);
    assert.match(asked[0].messages[0].content, /口播噪音/, '基础规则永远在');

    // 面板里显式选「基础规则」：这一次不加载技能
    const base = await api('/api/assets/' + asset.id + '/tidy', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ skill: '' })
    });
    assert.equal(base.status, 200);
    assert.equal((await base.json()).skillName, '');
    assert.ok(!/把操作抽成有序步骤/.test(asked[1].messages[0].content));

    // 显式给一个不存在的技能：400，不静默换成别的规则
    const bad = await api('/api/assets/' + asset.id + '/tidy', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ skill: '没有这个技能' })
    });
    assert.equal(bad.status, 400);
  });

  // 绑定的技能文件没了：回退基础规则，并把缺失的 id 带回去
  fs.rmSync(path.join(skillDir, '教程步骤化.md'));
  await withFakeProvider(async (asked) => {
    const res = await api('/api/assets/' + asset.id + '/tidy', { method: 'POST' });
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.skillMissing, '教程步骤化');
    assert.match(asked[0].messages[0].content, /口播噪音/);
  });
});

