// 排序是最容易静默写反的一段（日期符号、方向、空值），单独钉住。
import test from 'node:test';
import assert from 'node:assert/strict';

globalThis.window = globalThis;
await import('../js/ui.js');

const V = window.AtlasView;

function asset(id, extra) {
  return Object.assign({
    id: id, title: id, updatedAt: '2026-01-01T00:00:00', createdAt: '2026-01-01T00:00:00', bytes: 0, rating: 0
  }, extra);
}

const ids = (list) => list.map((a) => a.id);

test('发布时间：降序最新在前，升序最旧在前', () => {
  const list = [
    asset('old', { publishedAt: '2020-01-01T00:00:00' }),
    asset('new', { publishedAt: '2024-06-01T00:00:00' }),
    asset('mid', { publishedAt: '2022-03-01T00:00:00' })
  ];
  assert.deepEqual(ids(V.sortAssets(list, 'published', 'desc')), ['new', 'mid', 'old']);
  assert.deepEqual(ids(V.sortAssets(list, 'published', 'asc')), ['old', 'mid', 'new']);
});

test('发布时间缺失：两个方向都垫底', () => {
  const list = [asset('none', { publishedAt: '' }), asset('b', { publishedAt: '2022-03-01T00:00:00' })];
  assert.deepEqual(ids(V.sortAssets(list, 'published', 'desc')), ['b', 'none']);
  assert.deepEqual(ids(V.sortAssets(list, 'published', 'asc')), ['b', 'none']);
});

test('名称：升序 A–Z，降序 Z–A', () => {
  const list = [asset('b', { title: 'b' }), asset('a', { title: 'a' }), asset('c', { title: 'c' })];
  assert.deepEqual(ids(V.sortAssets(list, 'name', 'asc')), ['a', 'b', 'c']);
  assert.deepEqual(ids(V.sortAssets(list, 'name', 'desc')), ['c', 'b', 'a']);
});

test('评分：降序高分在前、未评分垫底', () => {
  const list = [asset('zero', { rating: 0 }), asset('five', { rating: 5 }), asset('three', { rating: 3 })];
  assert.deepEqual(ids(V.sortAssets(list, 'rating', 'desc')), ['five', 'three', 'zero']);
});

test('文件大小：降序大在前', () => {
  const list = [asset('small', { bytes: 10 }), asset('big', { bytes: 1000 })];
  assert.deepEqual(ids(V.sortAssets(list, 'size', 'desc')), ['big', 'small']);
});

test('每个字段都有默认方向', () => {
  assert.deepEqual(V.SORT_DEFAULT_DIR, { updated: 'desc', published: 'desc', created: 'desc', name: 'asc', size: 'desc', rating: 'desc' });
});
