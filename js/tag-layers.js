// 池轴分组与多标签匹配：纯函数，无 DOM 依赖，浏览器与 node 测试共用。
// 轴约定：P 平台 / A 内容域 / A2 域内子主题 / D 内容形态；没有轴的池（如 AI 生图参考）按平铺处理。
(function (root) {
  function axisOf(pool, tag) {
    return pool && pool.axes && pool.axes[tag] ? pool.axes[tag] : '';
  }

  function parentOf(pool, tag) {
    return pool && pool.parents && pool.parents[tag] ? pool.parents[tag] : '';
  }

  /** 每个轴上的标签集合；池没声明轴时全为空集。 */
  function axisSets(pool) {
    var sets = { A: new Set(), A2: new Set(), D: new Set(), P: new Set() };
    var tags = pool && Array.isArray(pool.tags) ? pool.tags : [];
    for (var i = 0; i < tags.length; i++) {
      var axis = axisOf(pool, tags[i]);
      if (sets[axis]) sets[axis].add(tags[i]);
    }
    return sets;
  }

  /** 按轴把选中的标签分组；池外标签落 '' 组。 */
  function groupByAxis(tags, pool) {
    var groups = {};
    (Array.isArray(tags) ? tags : []).forEach(function (t) {
      var axis = axisOf(pool, t);
      (groups[axis] = groups[axis] || []).push(t);
    });
    return groups;
  }

  /**
   * 多标签匹配：层与层之间恒为 AND，层内任一命中（OR）。
   * 「未分层」虚项（noTag.A / noTag.D）表示该轴一个标签都没有。
   */
  function matchesTags(assetTags, opts) {
    var tags = Array.isArray(assetTags) ? assetTags : [];
    var pool = opts.pool || null;
    var sets = axisSets(pool);
    var noTag = opts.noTag || {};

    if (noTag.A) {
      for (var i = 0; i < tags.length; i++) if (sets.A.has(tags[i])) return false;
    }
    if (noTag.D) {
      for (var j = 0; j < tags.length; j++) if (sets.D.has(tags[j])) return false;
    }

    var groups = groupByAxis(opts.tags || [], pool);
    var axes = Object.keys(groups);
    for (var k = 0; k < axes.length; k++) {
      var list = groups[axes[k]];
      if (!list.some(function (t) { return tags.indexOf(t) !== -1; })) return false;
    }
    return true;
  }

  /** 该轴一个标签都没有的素材（用于「未标主题 / 未标形态」虚项计数）。 */
  function hasAxisTag(assetTags, sets, axis) {
    var list = Array.isArray(assetTags) ? assetTags : [];
    var set = sets[axis];
    if (!set) return false;
    for (var i = 0; i < list.length; i++) if (set.has(list[i])) return true;
    return false;
  }

  var api = {
    axisOf: axisOf,
    parentOf: parentOf,
    axisSets: axisSets,
    groupByAxis: groupByAxis,
    matchesTags: matchesTags,
    hasAxisTag: hasAxisTag
  };
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.AtlasTagLayers = api;
})(typeof window !== 'undefined' ? window : null);
