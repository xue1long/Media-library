// 卡片脚的时间是三段分支（发布时间 / 回退更新时间 / 都没有），单独钉住。
import test from 'node:test';
import assert from 'node:assert/strict';

globalThis.window = globalThis;
window.AtlasData = { timeAgo: (iso) => (iso === '2026-11-30T10:00:00' ? '2 天前' : '?') };
await import('../js/ui.js');

const V = window.AtlasView;

test('有发布时间：显示绝对日期，悬停给完整时间', () => {
  const r = V.cardWhen({ publishedAt: '2025-12-19T19:27:48', updatedAt: '2026-12-02T12:24:46' });
  assert.deepEqual(r, { text: '2025-12-19', full: '2025-12-19 19:27' });
});

test('缺发布时间：回退「更新 X 天前」，不冒充发布时间', () => {
  const r = V.cardWhen({ publishedAt: '', updatedAt: '2026-11-30T10:00:00' });
  assert.deepEqual(r, { text: '更新 2 天前', full: '2026-11-30 10:00' });
});

test('发布时间为 null 同样回退；两者都空给破折号', () => {
  assert.equal(V.cardWhen({ publishedAt: null, updatedAt: '2026-11-30T10:00:00' }).text, '更新 2 天前');
  assert.deepEqual(V.cardWhen({ publishedAt: null, updatedAt: '' }), { text: '—', full: '' });
});

test('只有日期没有时分的发布时间：悬停不补假时间', () => {
  assert.deepEqual(V.cardWhen({ publishedAt: '2023-04-28' }), { text: '2023-04-28', full: '2023-04-28' });
});
