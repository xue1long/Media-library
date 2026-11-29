// 三层标签筛选的纯逻辑：轴分组、层间 AND / 层内任一命中、未分层虚项。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const sandbox = { window: {} };
vm.createContext(sandbox);
vm.runInContext(fs.readFileSync(new URL('../js/tag-layers.js', import.meta.url), 'utf8'), sandbox);
const TL = sandbox.window.AtlasTagLayers;

const pool = {
  tags: ['抖音', 'B站', '网文写作', '网文·情节结构', '实操教程', '案例拆解'],
  axes: {
    '抖音': 'P', 'B站': 'P',
    '网文写作': 'A',
    '网文·情节结构': 'A2',
    '实操教程': 'D', '案例拆解': 'D'
  },
  parents: { '网文·情节结构': '网文写作' }
};

const asset = (...tags) => tags;

test('平铺池（无轴）层内任一命中', () => {
  const flat = { tags: ['a', 'b', 'c'] };
  assert.equal(TL.matchesTags(asset('a', 'b'), { tags: ['a', 'b'], pool: flat }), true);
  assert.equal(TL.matchesTags(asset('a'), { tags: ['a', 'b'], pool: flat }), true);
  assert.equal(TL.matchesTags(asset('c'), { tags: ['a', 'b'], pool: flat }), false);
});

test('层与层之间恒为 AND', () => {
  // 平台 + 形态
  assert.equal(TL.matchesTags(asset('抖音', '实操教程'), { tags: ['抖音', '实操教程'], pool }), true);
  assert.equal(TL.matchesTags(asset('抖音'), { tags: ['抖音', '实操教程'], pool }), false);
  // 内容域 + 子主题
  assert.equal(TL.matchesTags(asset('网文写作', '网文·情节结构'), { tags: ['网文写作', '网文·情节结构'], pool }), true);
  assert.equal(TL.matchesTags(asset('网文写作'), { tags: ['网文写作', '网文·情节结构'], pool }), false);
});

test('同一层内任一命中', () => {
  const two = { tags: ['实操教程', '案例拆解'], pool };
  assert.equal(TL.matchesTags(asset('实操教程', '案例拆解'), two), true);
  assert.equal(TL.matchesTags(asset('实操教程'), two), true);
  assert.equal(TL.matchesTags(asset('网文写作'), two), false);
  // 平台一篇只有一个：选两个平台是并集，落到哪一个都算命中
  const platforms = { tags: ['抖音', 'B站'], pool };
  assert.equal(TL.matchesTags(asset('抖音'), platforms), true);
  assert.equal(TL.matchesTags(asset('小红书'), platforms), false);
});

test('未标主题 / 未标形态：该轴一个标签都没有', () => {
  assert.equal(TL.matchesTags(asset('抖音'), { tags: [], noTag: { A: true }, pool }), true);
  assert.equal(TL.matchesTags(asset('网文写作'), { tags: [], noTag: { A: true }, pool }), false);
  // 只挂了子主题、没有父域也算「未标主题」——数据里不存在这种，但语义要确定。
  assert.equal(TL.matchesTags(asset('网文·情节结构'), { tags: [], noTag: { A: true }, pool }), true);
  assert.equal(TL.matchesTags(asset('实操教程'), { tags: [], noTag: { D: true }, pool }), false);
  assert.equal(TL.matchesTags(asset('抖音'), { tags: [], noTag: { D: true }, pool }), true);
});

test('池外标签落空轴组，与池内标签同层则并集、跨层则还是要满足', () => {
  assert.equal(TL.matchesTags(asset('外来标签'), { tags: ['外来标签'], pool }), true);
  // 池外标签与平台分属两层：层间 AND，所以平台层不能被省掉。
  assert.equal(TL.matchesTags(asset('外来标签', '抖音'), { tags: ['外来标签', '抖音'], pool }), true);
  assert.equal(TL.matchesTags(asset('外来标签'), { tags: ['外来标签', '抖音'], pool }), false);
});

test('轴与父级读取', () => {
  assert.equal(TL.axisOf(pool, '网文·情节结构'), 'A2');
  assert.equal(TL.axisOf(pool, '不存在'), '');
  assert.equal(TL.parentOf(pool, '网文·情节结构'), '网文写作');
  assert.equal(TL.parentOf(pool, '网文写作'), '');
  assert.deepEqual([...TL.axisSets(pool).A], ['网文写作']);
  assert.deepEqual([...TL.axisSets(pool).D].sort(), ['实操教程', '案例拆解'].sort());
});
