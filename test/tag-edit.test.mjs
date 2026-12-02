// 标签就地编辑的纯逻辑：域单选、子主题补父、形态多选、上限 5、同层级候选。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const pool = {
  tags: ['抖音', 'B站', '网文写作', '生活与娱乐', '网文·情节结构', '网文·人物塑造', '实操教程', '案例拆解'],
  axes: {
    '抖音': 'P', 'B站': 'P',
    '网文写作': 'A', '生活与娱乐': 'A',
    '网文·情节结构': 'A2', '网文·人物塑造': 'A2',
    '实操教程': 'D', '案例拆解': 'D'
  },
  parents: { '网文·情节结构': '网文写作', '网文·人物塑造': '网文写作' }
};

const sandbox = {
  window: {},
  document: { addEventListener() {}, createElement() { return { style: {}, setAttribute() {}, appendChild() {}, querySelector() { return null; }, getBoundingClientRect() { return {}; } }; }, body: { appendChild() {} } },
  console
};
sandbox.window.AtlasStore = {
  pools: () => ({ default: 'p.json', collections: { '测试库': 'p.json' }, pools: { 'p.json': pool } })
};
vm.createContext(sandbox);
const load = (f) => vm.runInContext(fs.readFileSync(new URL(f, import.meta.url), 'utf8'), sandbox);
load('../js/tag-layers.js');
load('../js/tag-edit.js');
const TE = sandbox.window.AtlasTagEdit;

const next = (current, axis, tag) => TE.nextTags(pool, current, axis, tag);

test('平台只读：点平台不改标签', () => {
  const tags = ['B站', '网文写作', '网文·情节结构'];
  assert.deepEqual(next(tags, 'P', '抖音'), tags);
});

test('内容域单选：换域会清掉旧域与旧子主题', () => {
  const tags = ['B站', '网文写作', '网文·情节结构', '实操教程'];
  assert.deepEqual(next(tags, 'A', '生活与娱乐'), ['B站', '实操教程', '生活与娱乐']);
});

test('选子主题自动补父；取消只移除子主题', () => {
  assert.deepEqual(next(['B站', '网文写作'], 'A2', '网文·情节结构'), ['B站', '网文写作', '网文·情节结构']);
  assert.deepEqual(next(['B站', '网文写作', '网文·情节结构'], 'A2', '网文·情节结构'), ['B站', '网文写作']);
});

test('选了别家的子主题会顺带换域', () => {
  const tags = ['B站', '生活与娱乐'];
  // 该 fixture 里子主题只挂在网文写作下
  assert.deepEqual(next(tags, 'A2', '网文·人物塑造'), ['B站', '网文写作', '网文·人物塑造']);
});

test('形态多选可开可关', () => {
  assert.deepEqual(next(['B站', '网文写作'], 'D', '实操教程'), ['B站', '网文写作', '实操教程']);
  assert.deepEqual(next(['B站', '网文写作', '实操教程'], 'D', '实操教程'), ['B站', '网文写作']);
});

test('上限 5：多出来的先丢子主题', () => {
  const tags = ['B站', '网文写作', '网文·情节结构', '网文·人物塑造', '实操教程'];
  const out = Array.from(next(tags, 'D', '案例拆解'));
  assert.equal(out.length, 5);
  assert.ok(out.includes('案例拆解'));
  assert.equal(out.filter((t) => t.indexOf('网文·') === 0).length, 1);
});

test('同层级候选：子主题按当前域过滤，平台不给候选', () => {
  assert.deepEqual(Array.from(TE.candidates(pool, ['B站', '网文写作'], 'A2')).sort(), ['网文·人物塑造', '网文·情节结构'].sort());
  assert.equal(Array.from(TE.candidates(pool, ['B站', '生活与娱乐'], 'A2')).length, 0);
  assert.equal(Array.from(TE.candidates(pool, ['B站', '网文写作'], 'P')).length, 0);
  assert.equal(TE.axisOfTag({ collection: '测试库', tags: [] }, '网文·情节结构'), 'A2');
});

test('平铺池（无轴）：普通多选切换', () => {
  const flat = { tags: ['a', 'b', 'c'], axes: {}, parents: {} };
  assert.deepEqual(Array.from(TE.nextTags(flat, ['a'], '', 'b')), ['a', 'b']);
  assert.deepEqual(Array.from(TE.nextTags(flat, ['a', 'b'], '', 'b')), ['a']);
});

// AI 生图参考那种多轴分组池（S/B/U/M/J）：除平台外都是普通多选，点一下必须真的换标签。
const aiPool = {
  tags: ['摄影', '插画', '人像·自拍', '产品', '社交媒体帖子', '电商主图', 'Imge-2', '参考'],
  axes: {
    '摄影': 'S', '插画': 'S', '人像·自拍': 'B', '产品': 'B',
    '社交媒体帖子': 'U', '电商主图': 'U', 'Imge-2': 'M', '参考': 'J'
  },
  parents: {}
};

test('多轴分组池：S/B/U/M 点选真的切换（不再是静默无操作）', () => {
  assert.deepEqual(Array.from(TE.nextTags(aiPool, ['摄影'], 'S', '插画')), ['摄影', '插画']);
  assert.deepEqual(Array.from(TE.nextTags(aiPool, ['摄影', '插画'], 'S', '插画')), ['摄影']);
  assert.deepEqual(Array.from(TE.nextTags(aiPool, ['摄影'], 'U', '电商主图')), ['摄影', '电商主图']);
  assert.deepEqual(Array.from(TE.nextTags(aiPool, ['人像·自拍'], 'B', '产品')), ['人像·自拍', '产品']);
  assert.deepEqual(Array.from(TE.nextTags(aiPool, ['摄影'], 'M', 'Imge-2')), ['摄影', 'Imge-2']);
  // 平台在多轴池里同样只读
  assert.deepEqual(Array.from(TE.nextTags(aiPool, ['摄影'], 'P', '插画')), ['摄影']);
});

test('多轴分组池：同轴候选按该轴过滤', () => {
  assert.deepEqual(Array.from(TE.candidates(aiPool, ['摄影'], 'B')).sort(), ['产品', '人像·自拍'].sort());
  assert.deepEqual(Array.from(TE.candidates(aiPool, [], 'S')).sort(), ['摄影', '插画'].sort());
  assert.deepEqual(Array.from(TE.candidates(aiPool, [], 'J')), ['参考']);
});
