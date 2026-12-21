(function () {
  var D = window.AtlasData;
  var T = window.AtlasThumb;
  var S = window.AtlasStore;
  var V = window.AtlasView;
  var TL = window.AtlasTagLayers;
  var MD = window.AtlasMd || { toHTML: function (t) { return esc(t); } };
  var esc = V.esc;
  var parseDate = V.parseDate;
  var toast = V.toast;
  var statusPill = V.statusPill;
  var versionList = V.versionList;
  var copyText = V.copyText;

  var $ = function (sel, root) { return (root || document).querySelector(sel); };
  var $$ = function (sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); };

  var ICON = {
    check: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12.5l4 4L19 7"/></svg>',
    star: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"><path d="M12 4l2.4 4.9 5.4.8-3.9 3.8.9 5.4-4.8-2.6-4.8 2.6.9-5.4L4.2 9.7l5.4-.8Z"/></svg>',
    close: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg>',
    search: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><circle cx="11" cy="11" r="6"/><path d="m16 16 4 4"/></svg>',
    empty: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M4 8l3-4h10l3 4v10a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2Z"/><path d="M4 8h16"/><path d="M9 12h6"/></svg>',
    trash: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><path d="M4 7h16M9 7V5h6v2M6 7l1 13h10l1-13"/><path d="M10 11v5M14 11v5"/></svg>',
    alert: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><path d="M12 8v5M12 16.5v.5"/><path d="M10.3 4.6 3.5 17a1.8 1.8 0 0 0 1.6 2.7h13.8a1.8 1.8 0 0 0 1.6-2.7L13.7 4.6a2 2 0 0 0-3.4 0Z"/></svg>',
    info: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><circle cx="12" cy="12" r="8"/><path d="M12 11v5M12 8v.5"/></svg>',
    play: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M8 5.5v13l11-6.5z"/></svg>'
  };

  // 缩略图密度：卡片视图用 CSS 断点，自适应视图用 JS 计算列数。
  var DENSITY = {
    s: { grid: 190, mason: 180 },
    m: { grid: 240, mason: 262 },
    l: { grid: 310, mason: 344 }
  };

  var STATUS_LABEL = { ready: '已就绪', 'index-only': '仅索引', processing: '转码中', error: '预览失败' };
  var VIEW_LABEL = { grid: '卡片视图', auto: '自适应视图', list: '列表视图' };
  var SORT_LABEL = { updated: '更新时间', published: '发布时间', created: '创建时间', name: '名称', size: '文件大小', rating: '评分' };
  var SMART_KEY = 'atlas:smart:v1';
  var COLUMNS_KEY = 'atlas:listColumns';

  // 列表可选列：顺序即展示顺序；名称列固定，不在这里。
  var LIST_COLUMNS = {
    type: { label: '类型', cell: function (a) { return typeLabel(a.type); } },
    collection: { label: '集合', cell: function (a) { return a.collection || '未分类'; } },
    tags: { label: '标签', cell: function (a) { return a.tags.length ? a.tags.join(' · ') : '—'; } },
    author: { label: '作者', cell: function (a) { return a.author || '—'; } },
    uses: { label: '引用', num: true, cell: function (a) { return String(a.uses || 0); } },
    dims: { label: '尺寸', cell: function (a) { return a.dims || '—'; } },
    ext: { label: '格式', cell: function (a) { return a.ext || '—'; } },
    size: { label: '大小', num: true, cell: function (a) { return D.formatBytes(a.bytes); } },
    created: { label: '创建', num: true, cell: function (a) { return D.timeAgo(a.createdAt); } },
    updated: { label: '更新', num: true, cell: function (a) { return D.timeAgo(a.updatedAt); } },
    lastUsed: { label: '最近使用', num: true, cell: function (a) { return a.lastUsed ? D.timeAgo(a.lastUsed) : '—'; } },
    color: { label: '色系', cell: function (a) { var k = D.colorOf(a); return k ? D.colorLabel(k) : '—'; } },
    status: { label: '状态', cell: function (a) { return STATUS_LABEL[a.status] || STATUS_LABEL.ready; } }
  };
  var LIST_COLUMN_ORDER = ['type', 'collection', 'tags', 'author', 'uses', 'dims', 'ext', 'size', 'created', 'updated', 'lastUsed', 'color', 'status'];
  var DEFAULT_COLUMNS = ['type', 'collection', 'size', 'updated'];

  function loadColumns() {
    try {
      var raw = localStorage.getItem(COLUMNS_KEY);
      if (!raw) return DEFAULT_COLUMNS.slice();
      var arr = JSON.parse(raw);
      if (!Array.isArray(arr)) return DEFAULT_COLUMNS.slice();
      // 顺序是用户拖出来的：照存原样，只滤掉已经不存在的列。
      return arr.filter(function (k) { return LIST_COLUMNS[k]; });
    } catch (e) { return DEFAULT_COLUMNS.slice(); }
  }

  var state = {
    scope: 'all',
    type: 'all',
    collection: null,
    tags: [],
    noTag: { A: false, D: false },
    tagShowExternal: false,
    color: null,
    q: '',
    sort: 'updated',
    sortDir: 'desc',
    view: 'grid',
    density: 'm',
    columns: DEFAULT_COLUMNS.slice(),
    filters: { fav: false, status: null },
    selected: {},
    shownIds: [],
    selSig: '',
    tidyOpen: false,
    decomposeOpen: false,
    openId: null,
    pendingFiles: [],
    collectionsExpanded: false,
    limit: 240,
    limitSig: '',
    promptHits: null,
    smartId: null,
    frame: 0
  };

  var els = {
    results: $('#results'),
    resultsFoot: $('#resultsFoot'),
    crumb: $('#crumbCurrent'),
    search: $('#searchInput'),
    sort: $('#sortSelect'),
    sortDir: $('#sortDirBtn'),
    viewGrid: $('#viewGrid'),
    viewAuto: $('#viewAuto'),
    viewList: $('#viewList'),
    colWrap: $('#colWrap'),
    colBtn: $('#colBtn'),
    colPop: $('#colPop'),
    colList: $('#colList'),
    sourceModal: $('#sourceModal'),
    sourceBody: $('#sourceBody'),
    sourceFoot: $('#sourceFoot'),
    sourceTitle: $('#sourceTitle'),
    sourceSub: $('#sourceSub'),
    sourceClose: $('#sourceClose'),
    sourceColBtn: $('#sourceColBtn'),
    sourceColPop: $('#sourceColPop'),
    sourceColList: $('#sourceColList'),
    densityBtns: $$('[data-density]'),
    rail: $('#filterRail'),
    favFilter: $('#favFilter'),
    filterToggle: $('#filterToggle'),
    tagBand: $('#tagBand'),
    sideCollections: $('#sideCollections'),
    manageCollections: $('#manageCollections'),
    collectionModal: $('#collectionModal'),
    settingsModal: $('#settingsModal'),
    collectionList: $('#collectionList'),
    collectionCreate: $('#collectionCreate'),
    newCollectionName: $('#newCollectionName'),
    collectionClose: $('#collectionClose'),
    cond: {
      type: { btn: $('#condTypeBtn'), pop: $('#condType') },
      color: { btn: $('#condColorBtn'), pop: $('#condColor') },
      collection: { btn: $('#condCollectionBtn'), pop: $('#condCollection') },
      status: { btn: $('#condStatusBtn'), pop: $('#condStatus') }
    },
    selectionBar: $('#selectionBar'),
    selCount: $('#selCount'),
    selectAllBtn: $('#selectAllBtn'),
    selStars: $('#selStars'),
    drawer: $('#drawer'),
    drawerClose: $('#drawerClose'),
    drawerBody: $('#drawerBody'),
    drawerTitle: $('#drawerTitle'),
    drawerType: $('#drawerType'),
    drawerPrev: $('#drawerPrev'),
    drawerNext: $('#drawerNext'),
    uploadModal: $('#uploadModal'),
    modalScrim: $('#modalScrim'),
    fileList: $('#fileList'),
    uploadCollection: $('#uploadCollection'),
    startUpload: $('#startUpload'),
    mergeUpload: $('#mergeUpload'),
    agentPanel: $('#agentPanel'),
    agentFab: $('#agentFab'),
    agentMsgs: $('#agentMsgs'),
    agentInput: $('#agentInput'),
    agentCtx: $('#agentCtx'),
    toast: $('#toast'),
    live: $('#live'),
    sidebar: $('#sidebar'),
    sidebarScrim: $('#sidebarScrim'),
    navToggle: $('#navToggle')
  };

  var searchTimer = null;
  var resizeTimer = null;
  var PAGE = 240; // 一次渲染的卡片上限
  var lastFocus = null;
  var agentSeeded = false;
  var drawerAnchor = null;
  // 来源素材浮层：一个监控对象（来源边界）下的素材。列与素材库共用 state.columns，排序各自独立。
  var watch = { target: null, ids: [], assets: [], sort: 'published', sortDir: 'desc', limit: PAGE, nav: null };

  /* ---------------- 数据与查询 ---------------- */

  function findAsset(id) { return S.byId(id); }
  function favMap() { return S.getFavorites(); }

  function isRecent(asset) {
    if (!asset.lastUsed) return false;
    return (Date.now() - parseDate(asset.lastUsed).getTime()) <= 7 * 864e5;
  }

  function matches(a, s, favs) {
    if (s.scope === 'recent' && !isRecent(a)) return false;
    if (s.scope === 'favorite' && !favs[a.id]) return false;
    if (s.scope === 'unfiled' && a.collection) return false;
    if (s.scope === 'untagged' && a.tags && a.tags.length) return false;
    if (s.scope !== 'trash') {
      if (s.collection && a.collection !== s.collection) return false;
      if ((s.tags && s.tags.length) || (s.noTag && (s.noTag.A || s.noTag.D))) {
        var pool = s.collection ? poolOf(s.collection) : null;
        if (!TL.matchesTags(a.tags || [], { tags: s.tags || [], noTag: s.noTag, pool: pool })) return false;
      }
      if (s.color && D.colorOf(a) !== s.color) return false;
      if (s.filters && s.filters.fav && !favs[a.id]) return false;
      if (s.filters && s.filters.status && a.status !== s.filters.status) return false;
    }
    if (s.q) {
      var hay = (a.title + ' ' + a.tags.join(' ') + ' ' + a.author + ' ' + a.id + ' ' +
        (a.collection || '') + ' ' + (a.desc || '') + ' ' + (a.source || '') + ' ' + (a.prompt || '')).toLowerCase();
      // 提示词不在首屏快照里（1390 万字），命中集合由 /api/search 单独给。
      if (hay.indexOf(s.q.toLowerCase()) === -1 && !(state.promptHits && state.promptHits[a.id])) return false;
    }
    return true;
  }

  function sourceList() {
    return state.scope === 'trash' ? S.trash() : S.assets();
  }

  function baseList() {
    var favs = favMap();
    return sourceList().filter(function (a) { return matches(a, state, favs); });
  }

  // 以当前筛选为基底，套一个假设条件后统计数量（条件菜单里显示 "· N 项"）。
  function countWith(patch) {
    var favs = favMap();
    var s = {
      scope: state.scope,
      collection: state.collection,
      tags: state.tags,
      color: state.color,
      q: state.q,
      filters: state.filters
    };
    if (patch) {
      if ('collection' in patch) s.collection = patch.collection;
      if ('tags' in patch) s.tags = patch.tags;
      if ('color' in patch) s.color = patch.color;
      if (patch.filters) s.filters = { fav: 'fav' in patch.filters ? patch.filters.fav : state.filters.fav, status: 'status' in patch.filters ? patch.filters.status : state.filters.status };
    }
    return sourceList().filter(function (a) {
      if (state.type !== 'all' && a.type !== state.type) return false;
      return matches(a, s, favs);
    }).length;
  }

  /* ---------------- 打标池与 facet 计数 ---------------- */

  var poolRegCache = null;

  function poolOf(collection) {
    var P = S.pools();
    var file = P.collections[collection] || P.default;
    return file && P.pools && P.pools[file] ? P.pools[file] : null;
  }

  function tagInPool(pool, tag) {
    if (!pool) return false;
    if (pool.tags.indexOf(tag) !== -1) return true;
    // 别名：旧名仍算池内，等重打标后再消失。
    if (pool.aliases && pool.aliases[tag]) return true;
    if (!poolRegCache || poolRegCache.pool !== pool) {
      poolRegCache = { pool: pool, res: (pool.patterns || []).map(function (src) { return new RegExp(src); }) };
    }
    return poolRegCache.res.some(function (re) { return re.test(tag); });
  }

  /** 一次遍历出候选计数：每个标签自身的命中数（选中的标签不计入）。 */
  function tagFacets() {
    var favs = favMap();
    var s = {
      scope: state.scope,
      collection: state.collection,
      tags: [],
      color: state.color,
      q: state.q,
      filters: state.filters
    };
    var counts = Object.create(null);
    var total = 0;
    sourceList().forEach(function (a) {
      if (state.type !== 'all' && a.type !== state.type) return;
      if (!matches(a, s, favs)) return;
      total += 1;
      (a.tags || []).forEach(function (t) { counts[t] = (counts[t] || 0) + 1; });
    });
    return { counts: counts, total: total };
  }

  /** 某一层的候选计数：忽略本层已选，保证单选的域也能看到其它域的数量。 */
  function facetFor(axis) {
    var pool = state.collection ? poolOf(state.collection) : null;
    var sets = TL.axisSets(pool);
    var ignore = axis === 'A'
      ? new Set(Array.from(sets.A).concat(Array.from(sets.A2)))
      : (sets[axis] || new Set());
    var s = {
      scope: state.scope,
      collection: state.collection,
      tags: state.tags.filter(function (t) { return !ignore.has(t); }),
      noTag: { A: state.noTag.A && axis !== 'A', D: state.noTag.D && axis !== 'D' },
      color: state.color,
      q: state.q,
      filters: state.filters
    };
    var counts = Object.create(null);
    var total = 0;
    var none = 0;
    var favs = favMap();
    sourceList().forEach(function (a) {
      if (state.type !== 'all' && a.type !== state.type) return;
      if (!matches(a, s, favs)) return;
      total += 1;
      var hit = false;
      (a.tags || []).forEach(function (t) {
        if (!sets[axis] || !sets[axis].has(t)) return;
        hit = true;
        counts[t] = (counts[t] || 0) + 1;
      });
      if (!hit) none += 1;
    });
    return { counts: counts, total: total, none: none };
  }

  /** 一组筛选一行：左侧组名栏，右侧选项换行后仍与首项左对齐。 */
  function rowStart(label) {
    return '<div class="tag-row">' +
      '<span class="tag-row-label">' + esc(label) + '</span>' +
      '<div class="tag-row-items">';
  }
  var ROW_END = '</div></div>';

  /** 「池外 N 个」折叠开关（行内首项）。 */
  function externalButton(n) {
    return '<button class="tag-external" type="button" data-tag-external aria-expanded="' + (state.tagShowExternal ? 'true' : 'false') + '">' +
      n + ' 个 ' + (state.tagShowExternal ? '▾' : '▸') + '</button>';
  }

  function tagRow(tag, label, count, selected, title) {
    return '<button class="opt tag-opt' + (selected ? ' is-active' : '') + (count ? '' : ' is-zero') + '" type="button"' +
      ' data-rail="tag" data-value="' + esc(tag) + '" aria-pressed="' + (selected ? 'true' : 'false') + '"' +
      (title ? ' title="' + esc(title) + '"' : '') + '>' +
      '<span class="opt-label">' + esc(label) + '</span>' +
      '<span class="opt-count num">' + count + '</span></button>';
  }

  /** 「未标主题 / 未标形态」：该轴一个标签都没有。 */
  function virtualRow(axis, label, count, active) {
    return '<button class="opt tag-opt' + (active ? ' is-active' : '') + (count ? '' : ' is-zero') + '" type="button"' +
      ' data-virtual="' + axis + '" aria-pressed="' + (active ? 'true' : 'false') + '">' +
      '<span class="opt-label">' + esc(label) + '</span>' +
      '<span class="opt-count num">' + count + '</span></button>';
  }

  function clearRow(axis, label, active, count) {
    return '<button class="opt tag-opt' + (active ? ' is-active' : '') + '" type="button"' +
      ' data-clear-layer="' + axis + '" aria-pressed="' + (active ? 'true' : 'false') + '">' +
      '<span class="opt-label">' + esc(label) + '</span>' +
      '<span class="opt-count num">' + count + '</span></button>';
  }

  function toggleTag(tag) {
    var pool = state.collection ? poolOf(state.collection) : null;
    var axis = pool ? TL.axisOf(pool, tag) : '';
    var parent = pool ? TL.parentOf(pool, tag) : '';
    var selected = state.tags.indexOf(tag) !== -1;
    if (axis === 'A') {
      // 内容域单选：选新的域会清掉旧域与所有子主题。
      state.tags = state.tags.filter(function (t) {
        return pool ? (TL.axisOf(pool, t) !== 'A' && TL.axisOf(pool, t) !== 'A2') : true;
      });
      if (!selected) state.tags.push(tag);
      state.noTag.A = false;
    } else if (axis === 'D') {
      // 内容形态单选：选新形态会清掉旧形态。
      state.tags = state.tags.filter(function (t) {
        return pool ? TL.axisOf(pool, t) !== 'D' : true;
      });
      if (!selected) state.tags.push(tag);
      state.noTag.D = false;
    } else if (axis === 'A2' && parent) {
      if (selected) {
        state.tags = state.tags.filter(function (t) { return t !== tag; });
      } else {
        state.tags = state.tags.filter(function (t) {
          return pool ? (TL.axisOf(pool, t) !== 'A' && TL.axisOf(pool, t) !== 'A2') : true;
        });
        state.tags.push(parent, tag);
        state.noTag.A = false;
      }
    } else if (selected) {
      state.tags = state.tags.filter(function (t) { return t !== tag; });
    } else {
      state.tags.push(tag);
    }
    // 标签筛选与「未打标签」范围互斥（同时命中必为空）。
    if (state.scope === 'untagged') state.scope = 'all';
    state.smartId = null;
  }

  /** 「未标主题 / 未标形态」虚项：该轴上一个标签都没有。 */
  function toggleNoTag(axis) {
    state.noTag[axis] = !state.noTag[axis];
    if (state.noTag[axis] && state.collection) {
      var pool = poolOf(state.collection);
      if (pool) {
        var want = axis === 'A' ? ['A', 'A2'] : [axis];
        state.tags = state.tags.filter(function (t) { return want.indexOf(TL.axisOf(pool, t)) === -1; });
      }
    }
    if (state.scope === 'untagged') state.scope = 'all';
    state.smartId = null;
  }

  function clearLayer(axis) {
    var pool = state.collection ? poolOf(state.collection) : null;
    var drop = axis === 'A' ? ['A', 'A2'] : [axis];
    if (pool) {
      state.tags = state.tags.filter(function (t) { return drop.indexOf(TL.axisOf(pool, t)) === -1; });
    }
    if (axis === 'A') state.noTag.A = false;
    if (axis === 'D') state.noTag.D = false;
    state.smartId = null;
  }

  function scopeTitle() {
    if (state.smartId) {
      var f = smartById(state.smartId);
      if (f) return f.name;
    }
    if (state.collection) return state.collection;
    if (state.tags.length) {
      return '标签 · ' + state.tags.join(' / ');
    }
    if (state.color) return '色系 · ' + D.colorLabel(state.color);
    if (state.scope === 'recent') return '最近使用';
    if (state.scope === 'favorite') return '收藏';
    if (state.scope === 'trash') return '回收站';
    if (state.scope === 'unfiled') return '未分类';
    if (state.scope === 'untagged') return '未打标签';
    return '素材库';
  }

  function sortList(list) {
    return V.sortAssets(list, state.sort, state.sortDir);
  }

  function typeMeta(a) {
    if (a.type === 'video') return (a.duration || '—') + ' · ' + a.ext;
    if (a.type === 'doc') return a.ext + ' · ' + a.pages + ' 页';
    if (a.type === 'article') return a.ext + ' · ' + a.pages + ' 屏';
    return a.dims;
  }

  var TYPE_KEYS = ['all', 'image', 'article', 'doc', 'video'];

  function typeLabel(type) { return D.TYPE_META[type].label; }

  /* ---------------- 智能文件夹 ---------------- */

  function loadSmart() {
    try {
      var raw = localStorage.getItem(SMART_KEY);
      var arr = raw ? JSON.parse(raw) : [];
      return Array.isArray(arr) ? arr.filter(function (f) { return f && f.id && f.name; }) : [];
    } catch (e) { return []; }
  }

  function saveSmartList(list) {
    try { localStorage.setItem(SMART_KEY, JSON.stringify(list)); } catch (e) {}
  }

  function smartById(id) {
    var list = loadSmart();
    for (var i = 0; i < list.length; i++) if (list[i].id === id) return list[i];
    return null;
  }

  function smartCount(q) {
    var favs = favMap();
    var s = {
      scope: q.scope || 'all',
      collection: q.collection || null,
      tags: q.tags || (q.tag ? [q.tag] : []),
      noTag: q.noTag || { A: false, D: false },
      color: q.color || null,
      q: q.q || '',
      filters: q.filters || { fav: false, status: null }
    };
    return S.assets().filter(function (a) {
      if (q.type && q.type !== 'all' && a.type !== q.type) return false;
      return matches(a, s, favs);
    }).length;
  }

  function currentQuery() {
    return {
      scope: state.scope,
      type: state.type,
      collection: state.collection,
      tags: state.tags.slice(),
      noTag: { A: !!state.noTag.A, D: !!state.noTag.D },
      color: state.color,
      q: state.q,
      sort: state.sort,
      dir: state.sortDir,
      filters: { fav: !!state.filters.fav, status: state.filters.status || null }
    };
  }

  function queryDirty() {
    return !!(state.type !== 'all' || state.collection || state.tags.length || state.color || state.q ||
      state.filters.fav || state.filters.status || state.noTag.A || state.noTag.D);
  }

  function autoSmartName() {
    var parts = [];
    if (state.collection) parts.push(state.collection);
    if (state.tags.length) {
      parts.push(state.tags.map(function (t) { return '#' + t; }).join(' / '));
    }
    if (state.noTag.A) parts.push('未标主题');
    if (state.noTag.D) parts.push('未标形态');
    if (state.color) parts.push(D.colorLabel(state.color) + '系');
    if (state.filters.status) parts.push(STATUS_LABEL[state.filters.status]);
    if (state.filters.fav) parts.push('收藏');
    if (state.type !== 'all') parts.push(typeLabel(state.type));
    if (state.q) parts.push('“' + state.q + '”');
    return parts.slice(0, 3).join(' · ') || '我的智能文件夹';
  }

  function applySmart(folder) {
    var q = folder.query || {};
    state.scope = q.scope || 'all';
    state.type = q.type || 'all';
    state.collection = q.collection || null;
    state.tags = Array.isArray(q.tags) ? q.tags.slice() : (q.tag ? [q.tag] : []);
    state.noTag = { A: !!(q.noTag && q.noTag.A), D: !!(q.noTag && q.noTag.D) };
    state.color = q.color || null;
    state.q = q.q || '';
    state.sort = q.sort || 'updated';
    state.sortDir = q.dir || V.SORT_DEFAULT_DIR[state.sort] || 'desc';
    state.filters = { fav: !!(q.filters && q.filters.fav), status: (q.filters && q.filters.status) || null };
    state.smartId = folder.id;
    els.search.value = state.q;
    closePops();
    render();
  }

  function renderSmart() {
    if (!els.smartList) return;
    var list = loadSmart();
    els.smartList.innerHTML = list.map(function (f) {
      return '<div class="smart-row">' +
        '<button class="side-link' + (state.smartId === f.id ? ' is-active' : '') + '" type="button" data-smart="' + esc(f.id) + '">' +
          '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"><path d="M6 4h12v16l-6-4-6 4Z"/></svg>' +
          esc(f.name) +
          '<span class="side-count">' + smartCount(f.query) + '</span>' +
        '</button>' +
        '<button class="smart-del" type="button" data-smart-del="' + esc(f.id) + '" aria-label="删除智能文件夹 ' + esc(f.name) + '">' + ICON.close + '</button>' +
      '</div>';
    }).join('');
    els.smartEmpty.hidden = list.length > 0;
  }

  /* ---------------- 骨架 / 计数 ---------------- */

  function updateChrome(base) {
    var title = scopeTitle();
    els.crumb.textContent = title + (state.type !== 'all' ? ' / ' + typeLabel(state.type) : '');
    document.title = 'Atlas · ' + title;

    var favs = favMap();
    var allList = S.assets();
    var counts = { all: allList.length, unfiled: 0, untagged: 0, recent: 0, favorite: 0, trash: S.trash().length };
    allList.forEach(function (a) {
      if (!a.collection) counts.unfiled++;
      if (!a.tags || !a.tags.length) counts.untagged++;
      if (isRecent(a)) counts.recent++;
      if (favs[a.id]) counts.favorite++;
    });
    Object.keys(counts).forEach(function (k) {
      var el = $('[data-count="' + k + '"]');
      if (el) el.textContent = counts[k];
    });

    renderCollectionNav();

    $$('.side-link[data-scope]').forEach(function (btn) {
      var detached = state.collection || state.tags.length || state.color || state.smartId;
      btn.classList.toggle('is-active', !detached && btn.getAttribute('data-scope') === state.scope);
    });
    $$('[data-collection]').forEach(function (btn) {
      btn.classList.toggle('is-active', btn.getAttribute('data-collection') === state.collection && !state.smartId);
    });
  }

  function initStorage() {
    var total = S.totalBytes(true);
    var quota = 10 * 1024 * 1024 * 1024;
    var pct = Math.max(1, Math.round(total / quota * 100));
    $('#storagePct').textContent = pct + '%';
    $('#storageBar').style.width = pct + '%';
    $('#storageUsed').textContent = D.formatBytes(total);
  }

  /* ---------------- 已选条件 ---------------- */

  function clearFilters() {
    state.collection = null;
    state.tags = [];
    state.noTag.A = false;
    state.noTag.D = false;
    state.color = null;
    state.filters.status = null;
    state.filters.fav = false;
    state.q = '';
    els.search.value = '';
    state.scope = 'all';
    state.type = 'all';
    state.smartId = null;
    render();
  }

  /* ---------------- 筛选条件条 ---------------- */

  function optRow(kind, value, label, count, active, dot) {
    return '<button class="opt' + (active ? ' is-active' : '') + '" type="button" data-rail="' + kind + '" data-value="' + esc(value) + '" aria-pressed="' + (active ? 'true' : 'false') + '">' +
      (dot ? '<span class="dot ' + dot + '"></span>' : '') +
      '<span class="opt-label">' + esc(label) + '</span>' +
      '<span class="opt-count num">' + count + '</span></button>';
  }

  function railValue(kind) {
    if (kind === 'type') return state.type === 'all' ? null : state.type;
    if (kind === 'color') return state.color;
    if (kind === 'collection') return state.collection;
    if (kind === 'status') return state.filters.status;
    return null;
  }

  function renderRail(base) {
    var labels = { type: '类型', color: '颜色', collection: '集合', status: '状态' };
    ['type', 'color', 'collection', 'status'].forEach(function (kind) {
      var c = els.cond[kind];
      var v = railValue(kind);
      var text = labels[kind];
      if (v) text += ' · ' + (kind === 'type' ? typeLabel(v) : kind === 'color' ? D.colorLabel(v) : kind === 'status' ? STATUS_LABEL[v] : v);
      c.btn.innerHTML = esc(text);
      c.btn.classList.toggle('is-set', !!v);
      c.btn.setAttribute('aria-expanded', c.pop.hidden ? 'false' : 'true');
    });

    els.favFilter.setAttribute('aria-pressed', state.filters.fav ? 'true' : 'false');
    els.favFilter.classList.toggle('is-set', !!state.filters.fav);

    // 类型：候选计数按「其它条件过滤后」算，不含类型自身。
    var typeCounts = { all: 0, image: 0, article: 0, doc: 0, video: 0 };
    base.forEach(function (a) { typeCounts.all++; typeCounts[a.type]++; });
    els.cond.type.pop.innerHTML = '<p class="pop-title">类型</p>' +
      TYPE_KEYS.map(function (k) {
        return optRow('type', k, D.TYPE_META[k].label, typeCounts[k], state.type === k);
      }).join('');

    // 色系
    els.cond.color.pop.innerHTML = '<p class="pop-title">色系</p><div class="swatch-grid">' +
      D.PALETTES.map(function (k) {
        return '<button class="swatch" type="button" data-rail="color" data-value="' + k + '" aria-pressed="' + (state.color === k ? 'true' : 'false') +
          '" title="' + D.colorLabel(k) + ' · ' + countWith({ color: k }) + ' 项" style="--sw: var(--art-' + k + '-light)">' +
          '<span class="sr-only">' + D.colorLabel(k) + '</span></button>';
      }).join('') +
      '<button class="swatch swatch-all" type="button" data-rail="color" data-value="" aria-pressed="' + (state.color ? 'false' : 'true') + '">全部</button>' +
      '</div>';

    // 标签：池声明了内容域轴时按三层渲染（平台 / 内容域→子主题 / 内容形态），否则平铺。
    var facets = tagFacets();
    var counts = facets.counts;
    var pool = state.collection ? poolOf(state.collection) : null;
    var sets = pool ? TL.axisSets(pool) : null;
    var layered = !!(pool && sets && sets.A.size);
    var rowSel = function (t) { return state.tags.indexOf(t) !== -1; };
    var allChip = tagRow('', '全部标签', facets.total, !state.tags.length && !state.noTag.A && !state.noTag.D);
    var tagHtml = '';
    if (layered) {
      tagHtml = rowStart('标签') + allChip + ROW_END;
      var domain = null;
      state.tags.forEach(function (t) { if (sets.A.has(t)) domain = t; });
      var domF = facetFor('A');
      var subF = facetFor('A2');
      var shapeF = facetFor('D');
      var platF = facetFor('P');
      if (sets.P.size) {
        tagHtml += rowStart('平台') + Array.from(sets.P).map(function (t) {
          return tagRow(t, t, platF.counts[t] || 0, rowSel(t));
        }).join('') + ROW_END;
      }
      tagHtml += rowStart('内容') +
        clearRow('A', '全部主题', !domain && !state.noTag.A, domF.total) +
        Array.from(sets.A).map(function (t) {
          return tagRow(t, t, domF.counts[t] || 0, domain === t);
        }).join('') +
        virtualRow('A', '未标主题', domF.none, state.noTag.A) + ROW_END;
      if (domain) {
        var kids = Array.from(sets.A2).filter(function (t) { return TL.parentOf(pool, t) === domain; });
        if (kids.length) {
          tagHtml += rowStart('主题') +
            kids.map(function (t) {
              // 组名已限定在这个域内，前缀（网文·…）只在悬停时给出全名。
              var dot = t.indexOf('·');
              var short = dot > 0 && dot < t.length - 1 ? t.slice(dot + 1) : t;
              return tagRow(t, short, subF.counts[t] || 0, rowSel(t), short !== t ? t : '');
            }).join('') + ROW_END;
        }
      }
      tagHtml += rowStart('形态') +
        Array.from(sets.D).map(function (t) {
          return tagRow(t, t, shapeF.counts[t] || 0, rowSel(t));
        }).join('') +
        virtualRow('D', '未标形态', shapeF.none, state.noTag.D) + ROW_END;
      var externalLayered = [];
      Object.keys(counts).forEach(function (t) {
        if (tagInPool(pool, t)) return;
        externalLayered.push(t);
      });
      if (externalLayered.length) {
        tagHtml += rowStart('池外') +
          externalButton(externalLayered.length) +
          (state.tagShowExternal ? externalLayered.map(function (t) { return tagRow(t, t, counts[t] || 0, rowSel(t)); }).join('') : '') +
          ROW_END;
      }
    } else if (pool) {
      var poolTags = pool.tags;
      var external = [];
      Object.keys(counts).forEach(function (t) {
        if (tagInPool(pool, t)) return;
        external.push(t);
      });
      external.sort(function (p, r) { return (counts[r] || 0) - (counts[p] || 0); });
      var axisLabel = { S: '风格', B: '主体', T: '题材', U: '用途', M: '模型', J: '其他' };
      var groups = {};
      var grouped = false;
      poolTags.forEach(function (t) {
        var axis = pool.axes && pool.axes[t];
        var key = axis ? (axisLabel[axis] || axis) : '当前集合池';
        if (axis) grouped = true;
        (groups[key] = groups[key] || []).push(t);
      });
      var showCount = function (t) { return rowSel(t) ? facets.total : (counts[t] || 0); };
      // 行的顺序按轴定（怎么画 → 画什么 → 干嘛用 → 哪个模型 → 其它），不按标签在池里的先后。
      var axisRank = ['风格', '主体', '题材', '用途', '模型', '其他', '当前集合池'];
      var rank = function (key) { var i = axisRank.indexOf(key); return i === -1 ? axisRank.length : i; };
      if (grouped) {
        tagHtml = rowStart('标签') + allChip + ROW_END;
        Object.keys(groups).sort(function (p, r) { return rank(p) - rank(r); }).forEach(function (key) {
          tagHtml += rowStart(key) +
            groups[key].map(function (t) { return tagRow(t, t, showCount(t), rowSel(t)); }).join('') + ROW_END;
        });
      } else {
        tagHtml = rowStart('标签') + allChip + poolTags.map(function (t) {
          return tagRow(t, t, showCount(t), rowSel(t));
        }).join('') + ROW_END;
      }
      if (external.length) {
        tagHtml += rowStart('池外') +
          externalButton(external.length) +
          (state.tagShowExternal ? external.map(function (t) { return tagRow(t, t, showCount(t), rowSel(t)); }).join('') : '') +
          ROW_END;
      }
    } else {
      var hot = Object.keys(counts).sort(function (p, r) { return counts[r] - counts[p]; }).slice(0, 14);
      state.tags.forEach(function (t) { if (hot.indexOf(t) === -1) hot.unshift(t); });
      tagHtml = rowStart('标签') + allChip + ROW_END +
        rowStart('热门') + hot.map(function (t) {
          var c = rowSel(t) ? facets.total : (counts[t] || 0);
          return tagRow(t, t, c, rowSel(t));
        }).join('') + ROW_END;
    }
    els.tagBand.innerHTML = tagHtml;

    // 集合
    els.cond.collection.pop.innerHTML = '<p class="pop-title">集合</p>' +
      optRow('collection', '', '全部集合', countWith({ collection: null }), !state.collection) +
      D.COLLECTIONS.map(function (c) {
        return optRow('collection', c.name, c.name, countWith({ collection: c.name }), state.collection === c.name, c.dot);
      }).join('');

    // 状态
    els.cond.status.pop.innerHTML = '<p class="pop-title">状态</p>' +
      optRow('status', '', '全部状态', countWith({ filters: { status: null } }), !state.filters.status) +
      ['ready', 'index-only', 'processing', 'error'].map(function (k) {
        return optRow('status', k, STATUS_LABEL[k], countWith({ filters: { status: k } }), state.filters.status === k,
          k === 'ready' ? 'dot-ok' : k === 'index-only' || k === 'processing' ? 'dot-warn' : 'dot-danger');
      }).join('');
  }

  function closePops() {
    Object.keys(els.cond).forEach(function (k) {
      els.cond[k].pop.hidden = true;
      els.cond[k].btn.setAttribute('aria-expanded', 'false');
    });
    els.colPop.hidden = true;    els.colBtn.setAttribute('aria-expanded', 'false');
    if (els.sourceColPop) { els.sourceColPop.hidden = true; els.sourceColBtn.setAttribute('aria-expanded', 'false'); }
  }

  function toggleCond(kind) {
    var pop = els.cond[kind].pop;
    var willOpen = pop.hidden;
    closePops();
    pop.hidden = !willOpen;
    els.cond[kind].btn.setAttribute('aria-expanded', willOpen ? 'true' : 'false');
  }

  /* ---------------- 视图渲染 ---------------- */

  function favButton(asset, cls) {
    var on = S.isFavorite(asset.id);
    return '<button class="fav ' + (cls || '') + '" type="button" data-fav="' + asset.id + '" aria-pressed="' + on + '" aria-label="' + (on ? '取消收藏' : '收藏') + ' ' + esc(asset.title) + '">' + ICON.star + '</button>';
  }

  /** 五颗星：点第 N 颗 = N 分，再点同一颗清零；0 分在卡片上只在 hover 时出现。 */
  function starRow(asset, cls) {
    var n = Number(asset.rating) || 0;
    var stars = '';
    for (var i = 1; i <= 5; i++) {
      stars += '<button class="star' + (i <= n ? ' is-lit' : '') + '" type="button"' +
        ' data-rate="' + i + '" data-rate-id="' + asset.id + '"' +
        ' aria-label="给「' + esc(asset.title) + '」评 ' + i + ' 星"' +
        ' aria-pressed="' + (i === n ? 'true' : 'false') + '">' + ICON.star + '</button>';
    }
    return '<span class="stars' + (n ? ' has-rating' : '') + (cls ? ' ' + cls : '') + '" role="group" aria-label="评分（当前 ' + n + ' 星）">' + stars + '</span>';
  }

  function checkButton(asset) {
    var on = !!state.selected[asset.id];
    return '<button class="check" type="button" role="checkbox" aria-checked="' + on + '" data-check="' + asset.id + '" aria-label="选择 ' + esc(asset.title) + '">' + ICON.check + '</button>';
  }

  function renderGrid(list) {
    var html = '<div class="asset-grid">';
    list.forEach(function (a) {
      var sel = state.selected[a.id] ? ' is-selected' : '';
      var when = V.cardWhen(a);
      html += '<article class="asset-card' + sel + '" data-id="' + a.id + '">' +
        '<button class="card-open" type="button" data-open="' + a.id + '" aria-label="查看 ' + esc(a.title) + ' 的详情"></button>' +
        T.media(a) + checkButton(a) +
        '<div class="card-body">' +
          '<h3 class="card-title">' + esc(a.title) + '</h3>' +
          '<div class="card-meta"><span>' + esc(typeMeta(a)) + '</span><span class="sep">·</span><span>' + esc(a.collection || '未分类') + '</span></div>' +
          '<div class="card-tags">' +
          (a.status === 'index-only' ? '<span class="tag tag-index-only" title="只有索引，没有正文">仅索引</span>' : '') +
          a.tags.slice(0, 3).map(function (t) {
            return '<button class="tag tag-filter" type="button" data-filter-tag="' + esc(t) + '" title="按「' + esc(t) + '」筛选">' + esc(t) + '</button>';
          }).join('') + '</div>' +
          '<div class="card-foot"><span class="when"' + (when.full ? ' title="' + esc(when.full) + '"' : '') + '>' + esc(when.text) + '</span>' +
          '<span class="card-actions">' + starRow(a) + favButton(a) + '</span></div>' +
        '</div>' +
      '</article>';
    });
    html += '</div>';
    return html;
  }

  // 自适应视图：按原始比例排列，文件名与尺寸在缩略图下方（参考 Eagle 的网格）。
  // 比例做上下限收敛：超长图（如 1080×4280）保留"明显更高"的观感，但不至于占满一屏。
  function ratioOf(a) {
    var m = /(\d+)\s*[×x]\s*(\d+)/.exec(String(a.dims || ''));
    if (m) {
      var w = Number(m[1]);
      var h = Number(m[2]);
      if (w > 0 && h > 0) return Math.min(2.4, Math.max(0.62, w / h));
    }
    if (a.type === 'doc') return 0.707;
    if (a.type === 'article') return 0.45;
    if (a.type === 'video') return 16 / 9;
    return 4 / 3;
  }

  function masonCard(a) {
    var sel = state.selected[a.id] ? ' is-selected' : '';
    return '<article class="mason-card' + sel + '" data-id="' + a.id + '">' +
      '<div class="mason-thumb" style="aspect-ratio: ' + ratioOf(a) + '">' + T.media(a) + '</div>' +
      '<div class="mason-cap">' +
        '<span class="name">' + esc(a.title) + '</span>' +
        '<div class="mason-meta"><span class="dims">' + esc(typeMeta(a)) + '</span>' +
        (a.status === 'index-only' ? '<span class="tag tag-index-only" title="只有索引，没有正文">仅索引</span>' : '') +
        starRow(a) + favButton(a) + '</div>' +
      '</div>' +
      '<button class="mason-open" type="button" data-open="' + a.id + '" aria-label="查看 ' + esc(a.title) + ' 的详情"></button>' +
      checkButton(a) +
    '</article>';
  }

  function renderMasonry(list) {
    var width = els.results.clientWidth || 900;
    var min = (DENSITY[state.density] || DENSITY.m).mason;
    var cols = Math.min(6, Math.max(1, Math.floor((width + 14) / (min + 14))));
    var buckets = [];
    for (var i = 0; i < cols; i++) buckets.push([]);
    list.forEach(function (a, i) { buckets[i % cols].push(a); });
    var html = '<div class="masonry">';
    buckets.forEach(function (items) {
      html += '<div class="mason-col">' + items.map(masonCard).join('') + '</div>';
    });
    return html + '</div>';
  }

  // 列头：可排序列带 data-sort（点一次切到该列、再点翻转方向），可拖列带 data-col-key + draggable。
  // s 是 {sort, sortDir}：素材库用 state，来源素材列表用自己的，两边渲染同一份列定义。
  function sortMark(key, s) {
    return s.sort === key ? '<span class="sort-mark">' + (s.sortDir === 'asc' ? '↑' : '↓') + '</span>' : '';
  }

  function sortedAttr(key, s) {
    return s.sort === key ? ' aria-sort="' + (s.sortDir === 'asc' ? 'ascending' : 'descending') + '"' : '';
  }

  function colHead(key, s) {
    var sortable = !!V.SORT_GET[key];
    return '<span role="columnheader" class="col-' + key + (sortable ? ' is-sortable' : '') +
      '" data-col-key="' + key + '" draggable="true"' +
      (sortable ? ' data-sort="' + key + '"' + sortedAttr(key, s) : '') +
      '>' + LIST_COLUMNS[key].label + sortMark(key, s) + '</span>';
  }

  function listHeadHtml(cols, s) {
    return '<div class="list-head" role="row">' +
      '<span class="list-check"></span><span class="list-media"></span>' +
      // 名称列固定：可点排序，但拖不走（它不参与 max-content 的列宽计算）。
      '<span role="columnheader" class="list-title-col is-sortable" data-sort="name"' + sortedAttr('name', s) + '>名称' + sortMark('name', s) + '</span>' +
      cols.map(function (k) { return colHead(k, s); }).join('') +
      '<span class="list-fav"></span>' +
    '</div>';
  }

  function colCell(asset, key) {
    var def = LIST_COLUMNS[key];
    return '<span class="list-cell col-' + key + (def.num ? ' num' : '') + '">' + esc(def.cell(asset)) + '</span>';
  }

  /** 点列头：换列就切过去（用该列的自然方向），同一列再点翻转方向。 */
  function applyHeadSort(target, field) {
    if (target.sort === field) target.sortDir = target.sortDir === 'asc' ? 'desc' : 'asc';
    else { target.sort = field; target.sortDir = V.SORT_DEFAULT_DIR[field] || 'desc'; }
  }

  /**
   * 列头交互：点表头排序、拖表头换列顺序。
   * 事件挂在列表容器上（委托），所以换 innerHTML 之后不用重绑。
   */
  function bindListHead(container, ctx) {
    var dragging = null;
    container.addEventListener('click', function (e) {
      var cell = e.target.closest('[data-sort]');
      if (cell) ctx.sort(cell.getAttribute('data-sort'));
    });
    container.addEventListener('dragstart', function (e) {
      var cell = e.target.closest('[data-col-key]');
      dragging = cell ? cell.getAttribute('data-col-key') : null;
      if (!dragging) return;
      if (e.dataTransfer) { e.dataTransfer.effectAllowed = 'move'; try { e.dataTransfer.setData('text/plain', dragging); } catch (err) {} }
      cell.classList.add('is-dragging');
    });
    container.addEventListener('dragend', function () {
      dragging = null;
      $$('.is-dragging, .is-drop-target', container).forEach(function (el) {
        el.classList.remove('is-dragging');
        el.classList.remove('is-drop-target');
      });
    });
    container.addEventListener('dragover', function (e) {
      var cell = e.target.closest('[data-col-key]');
      if (!dragging || !cell || cell.getAttribute('data-col-key') === dragging) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
      $$('.is-drop-target', container).forEach(function (el) { if (el !== cell) el.classList.remove('is-drop-target'); });
      cell.classList.add('is-drop-target');
    });
    container.addEventListener('drop', function (e) {
      var cell = e.target.closest('[data-col-key]');
      if (!dragging || !cell) return;
      e.preventDefault();
      var rect = cell.getBoundingClientRect();
      // 落在列头右半边就插到它后面，左半边插到前面。
      ctx.order(V.moveColumn(ctx.columns(), dragging, cell.getAttribute('data-col-key'), e.clientX > rect.left + rect.width / 2));
      dragging = null;
    });
  }

  function renderList(list) {
    var cols = state.columns;
    var html = '<div class="asset-list" role="table" aria-label="素材列表">' +
      listHeadHtml(cols, state);
    list.forEach(function (a) {
      var sel = state.selected[a.id] ? ' is-selected' : '';
      // 标签 / 作者单独成列后，名称副行不再重复它们。
      var bits = [];
      if (cols.indexOf('tags') === -1 && a.tags.length) bits.push(a.tags.join(' · '));
      if (cols.indexOf('author') === -1 && a.author) bits.push(a.author);
      if (D.frameCount(a) > 1) bits.push(D.frameCount(a) + ' 张');
      html += '<div class="list-row' + sel + '" data-id="' + a.id + '" role="row">' +
        '<button class="row-open" type="button" data-open="' + a.id + '" aria-label="查看 ' + esc(a.title) + ' 的详情"></button>' +
        '<span class="list-check">' + checkButton(a) + '</span>' +
        T.media(a) +
        '<div class="list-name list-title-col"><strong>' + esc(a.title) + '</strong>' +
          (bits.length ? '<span>' + esc(bits.join(' · ')) + '</span>' : '') + '</div>' +
        cols.map(function (k) { return colCell(a, k); }).join('') +
        favButton(a) +
      '</div>';
    });
    html += '</div>';
    return html;
  }

  function emptyState() {
    if (state.scope === 'trash') {
      return '<div class="empty"><span class="glyph">' + ICON.trash + '</span><h3>回收站是空的</h3><p>移入回收站的素材会保留在这里，可以随时恢复到素材库。</p><button class="btn btn-secondary btn-sm" type="button" data-clear="all">返回全部素材</button></div>';
    }
    if (state.scope === 'untagged' && !state.tags.length && !state.color && !state.q) {
      return '<div class="empty"><span class="glyph">' + ICON.empty + '</span><h3>没有未打标签的素材</h3><p>新上传的素材默认没有标签，补完标签后会自动离开这里。</p><button class="btn btn-secondary btn-sm" type="button" data-clear="all">返回全部素材</button></div>';
    }
    if (state.scope === 'unfiled' && !state.collection && !state.q) {
      return '<div class="empty"><span class="glyph">' + ICON.empty + '</span><h3>没有未分类素材</h3><p>上传时没有选择集合的素材会出现在这里，在详情里可以就地归类。</p><button class="btn btn-secondary btn-sm" type="button" data-clear="all">返回全部素材</button></div>';
    }
    return '<div class="empty"><span class="glyph">' + ICON.empty + '</span><h3>没有匹配的素材</h3><p>换个关键词，或清除当前的集合、标签、色系与筛选条件。</p><button class="btn btn-secondary btn-sm" type="button" data-clear="all">清除筛选</button></div>';
  }

  function renderSkeletons() {
    var html = '<div class="asset-grid">';
    for (var i = 0; i < 8; i++) {
      html += '<div class="skeleton"><div class="sk-thumb"></div><div class="sk-line"></div><div class="sk-line short"></div></div>';
    }
    html += '</div>';
    els.results.innerHTML = html;
    els.resultsFoot.innerHTML = '<span>正在读取素材…</span>';
  }

  function renderSelection() {
    var ids = selectedIds();
    els.selectionBar.hidden = ids.length === 0;
    els.selCount.textContent = ids.length;
    els.results.classList.toggle('select-mode', ids.length > 0);
    var trash = state.scope === 'trash';
    var removeBtn = $('#selRemove');
    if (removeBtn) removeBtn.textContent = trash ? '彻底删除' : '移入回收站';
    // 回收站里只留「恢复 / 彻底删除」：评分、收藏、下载都是对库里素材做的事。
    ['#selStars', '#selRateClear', '#selFavorite', '#selUnfavorite', '#selDownload'].forEach(function (sel) {
      var el = $(sel);
      if (el) el.hidden = trash;
    });
    var restoreBtn = $('#selRestore');
    if (restoreBtn) restoreBtn.hidden = !trash;
    // 全选只覆盖「已显示」的这一批，文案里带数量，避免和「全部筛选结果」混淆。
    var page = state.shownIds || [];
    var allOn = page.length > 0 && page.every(function (id) { return !!state.selected[id]; });
    els.selectAllBtn.textContent = allOn ? '取消全选' : '全选本页 ' + page.length;
    els.selectAllBtn.setAttribute('aria-pressed', allOn ? 'true' : 'false');
    els.selectAllBtn.disabled = page.length === 0;
  }

  function render() {
    var base = baseList();
    updateChrome(base);
    initStorage();

    var list = sortList(base.filter(function (a) { return state.type === 'all' || a.type === state.type; }));
    // 一次最多渲染 PAGE 张卡片：两万多条一次性插进 DOM 会直接把页面卡死。
    var sig = [state.scope, state.type, state.collection, state.tags.join(','),
      state.noTag.A ? 'nA' : '', state.noTag.D ? 'nD' : '', state.color, state.q, state.sort, state.sortDir, state.smartId, state.view].join('|');
    if (sig !== state.limitSig) { state.limitSig = sig; state.limit = PAGE; }
    // 换筛选/范围就清空选择：看不见的已选项最危险（旁边就是「移入回收站」）。换视图/排序不清。
    var selSig = [state.scope, state.type, state.collection, state.tags.join(','),
      state.noTag.A ? 'nA' : '', state.noTag.D ? 'nD' : '', state.color, state.q, state.smartId,
      state.filters.fav ? 'fav' : '', state.filters.status || ''].join('|');
    if (selSig !== state.selSig) { state.selSig = selSig; state.selected = {}; }
    var shown = list.slice(0, state.limit);
    state.shownIds = shown.map(function (a) { return a.id; });
    els.results.setAttribute('data-density', state.density);
    els.results.setAttribute('data-view', state.view);
    els.rail.hidden = state.scope === 'trash';

    els.viewGrid.setAttribute('aria-pressed', state.view === 'grid' ? 'true' : 'false');
    els.viewAuto.setAttribute('aria-pressed', state.view === 'auto' ? 'true' : 'false');
    els.viewList.setAttribute('aria-pressed', state.view === 'list' ? 'true' : 'false');
    els.colWrap.hidden = state.view !== 'list';
    if (state.view !== 'list') { els.colPop.hidden = true; els.colBtn.setAttribute('aria-expanded', 'false'); }
    els.sort.value = state.sort;
    els.sortDir.classList.toggle('is-asc', state.sortDir === 'asc');
    els.sortDir.setAttribute('aria-label', state.sortDir === 'asc' ? '升序，点击改为降序' : '降序，点击改为升序');
    els.sortDir.title = state.sortDir === 'asc' ? '升序' : '降序';
    els.densityBtns.forEach(function (b) {
      b.setAttribute('aria-pressed', b.getAttribute('data-density') === state.density ? 'true' : 'false');
    });

    if (!list.length) {
      els.results.innerHTML = emptyState();
    } else if (state.view === 'auto') {
      els.results.innerHTML = renderMasonry(shown);
    } else if (state.view === 'list') {
      els.results.innerHTML = renderList(shown);
    } else {
      els.results.innerHTML = renderGrid(shown);
    }

    els.resultsFoot.innerHTML = list.length
      ? '<span>已显示 <span class="num">' + shown.length + '</span> / <span class="num">' + base.length + '</span> 项</span>' +
        (shown.length < list.length
          ? '<button class="btn btn-secondary btn-sm" id="loadMore" type="button">显示更多（还有 ' + (list.length - shown.length) + ' 项）</button>'
          : '<span>按' + SORT_LABEL[state.sort] + (state.sortDir === 'asc' ? ' · 升序' : ' · 降序') + '排序 · ' + VIEW_LABEL[state.view] + '</span>')
      : '<span>当前范围没有素材</span><span></span>';

    renderSelection();
    renderRail(base);
    renderSmart();
    els.agentCtx.textContent = scopeTitle() + ' · ' + list.length + ' 项';
    els.live.textContent = '已显示 ' + list.length + ' 项素材';
  }

  /* ---------------- 选择与收藏 ---------------- */

  function toggleSelect(id) {
    if (state.selected[id]) delete state.selected[id];
    else state.selected[id] = true;
    $$('[data-id="' + id + '"]').forEach(function (el) {
      el.classList.toggle('is-selected', !!state.selected[id]);
      var c = el.querySelector('.check');
      if (c) c.setAttribute('aria-checked', state.selected[id] ? 'true' : 'false');
    });
    renderSelection();
  }

  function selectedIds() {
    return Object.keys(state.selected).filter(function (id) { return state.selected[id]; });
  }

  function rateAsset(btn) {
    var id = btn.getAttribute('data-rate-id');
    var a = findAsset(id);
    if (!a) return;
    var n = Number(btn.getAttribute('data-rate')) || 0;
    // 点当前那一颗 = 清零（0 分 = 未评分）
    S.setRating(a.id, (Number(a.rating) || 0) === n ? 0 : n);
    render();
    if (state.openId === a.id) renderDrawer(a.id);
  }

  function starPreview(e) {
    var star = e.target.closest('[data-rate]');
    if (!star || !star.parentNode) return;
    var n = Number(star.getAttribute('data-rate')) || 0;
    Array.prototype.forEach.call(star.parentNode.children, function (s, i) {
      s.classList.toggle('is-lit', i < n);
    });
  }

  function starPreviewEnd(e) {
    var group = e.target.closest('.stars');
    if (!group) return;
    if (e.relatedTarget && group.contains(e.relatedTarget)) return;
    var btn = group.querySelector('[data-rate-id]');
    var a = btn && findAsset(btn.getAttribute('data-rate-id'));
    var n = a ? Number(a.rating) || 0 : 0;
    Array.prototype.forEach.call(group.children, function (s, i) {
      s.classList.toggle('is-lit', i < n);
    });
  }

  function starKeys(e) {
    var star = e.target.closest('[data-rate]');
    if (!star) return;
    var a = findAsset(star.getAttribute('data-rate-id'));
    if (!a) return;
    var cur = Number(a.rating) || 0;
    if (e.key === '0') {
      e.preventDefault();
      S.setRating(a.id, 0);
      render();
      if (state.openId === a.id) renderDrawer(a.id);
      return;
    }
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    e.preventDefault();
    var next = Math.max(0, Math.min(5, cur + (e.key === 'ArrowRight' ? 1 : -1)));
    S.setRating(a.id, next);
    render();
    if (state.openId === a.id) {
      renderDrawer(a.id);
      var again = document.querySelector('#drawerBody [data-rate="' + Math.max(1, next) + '"]');
      if (again) again.focus();
    }
  }

  function toggleFavorite(id, silent) {
    var on = S.toggleFavorite(id);
    var current = findAsset(id);
    $$('[data-id="' + id + '"] [data-fav]').forEach(function (btn) {
      btn.setAttribute('aria-pressed', on ? 'true' : 'false');
      btn.setAttribute('aria-label', (on ? '取消收藏' : '收藏') + ' ' + (current ? current.title : ''));
    });
    if (state.openId === id) renderDrawer(id);
    updateChrome(baseList());
    if (!silent) toast(on ? '已加入收藏' : '已取消收藏', 'star');
    if (state.scope === 'favorite' || state.filters.fav) render();
    else renderSmart();
  }

  /* ---------------- 抽屉 ---------------- */

  function sourceHTML(src) {
    if (!src) return '<span class="is-empty">—</span>';
    if (/^https?:\/\//i.test(src)) {
      return '<a href="' + esc(src) + '" target="_blank" rel="noopener noreferrer">' + esc(src) + '</a>';
    }
    return esc(src);
  }

  // 复制任意文本（V.copyText 会把它当成 URL 解析，提示词不能走那条）。
  function copyRaw(text) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      return navigator.clipboard.writeText(text).then(function () { return true; }).catch(function () { return V.legacyCopy(text); });
    }
    return Promise.resolve(V.legacyCopy(text));
  }

  // 文件地址只能由服务端给（种子素材的绝对路径浏览器不知道）；文件不在就报错，不复制坏路径。
  function copyFilePath(asset, btn) {
    fetch('/api/assets/' + encodeURIComponent(asset.id) + '/file-path')
      .then(function (res) {
        return res.json().catch(function () { return {}; }).then(function (data) {
          if (!res.ok) throw new Error(data.error || '原始文件不存在');
          return data.path;
        });
      })
      .then(function (filePath) {
        if (btn) btn.title = filePath;
        return copyRaw(filePath).then(function (ok) {
          toast(ok ? '已复制文件地址' : '复制失败，请手动复制：' + filePath, ok ? 'ok' : 'error');
        });
      })
      .catch(function (err) { toast(err.message, 'error'); });
  }

  function swatchRow(currentKey) {
    return '<div class="color-row">' + D.PALETTES.map(function (k) {
      return '<button class="swatch" type="button" data-swatch="' + k + '" aria-pressed="' + (currentKey === k ? 'true' : 'false') +
        '" title="按「' + D.colorLabel(k) + '」色系筛选" style="--sw: var(--art-' + k + '-light)"><span class="sr-only">' + D.colorLabel(k) + '</span></button>';
    }).join('') + '</div>';
  }

  // 预览比例取原始比例；文档没有像素尺寸时用版式图的 4:3。
  function previewRatio(a) {
    var m = /(\d+)\s*[×x]\s*(\d+)/.exec(String(a.dims || ''));
    if (m) {
      var w = Number(m[1]);
      var h = Number(m[2]);
      if (w > 0 && h > 0) return Math.min(4, Math.max(0.16, w / h));
    }
    if (a.type === 'video') return 16 / 9;
    return 4 / 3;
  }

  // 多图素材：预览按当前帧渲染，帧切换只重画左栏，不动右栏滚动位置。
  function frameAssetOf(a, art, idx) {
    return {
      id: a.id, art: art, frame: typeof idx === 'number' ? idx : 0,
      remote: isRemoteAsset(a) && a.thumb !== 'none',
      type: a.type, status: a.status,
      dims: a.dims, pages: a.pages, ext: a.ext, duration: a.duration, src: a.src
    };
  }

  // 服务端托管的真实图（生图集 / Eagle / 上传）：缩略图走 /api/thumb/<id>?frame=N。
  function isRemoteAsset(a) {
    if (!a) return false;
    if (a.remote) return true;
    return !!(a.origin && a.origin.system && a.origin.system !== 'seed');
  }

  function frameStripHTML(a, frames, idx) {
    return '<div class="frame-strip" role="group" aria-label="多图素材的帧">' + frames.map(function (art, i) {
      return '<button type="button" data-frame="' + i + '" aria-pressed="' + (i === idx ? 'true' : 'false') +
        '" aria-label="查看第 ' + (i + 1) + ' 张">' + T.art(frameAssetOf(a, art, i)) + '</button>';
    }).join('') + '</div>';
  }

  function previewHTML(a) {
    var frames = D.framesOf(a);
    var idx = Math.min(Math.max(state.frame || 0, 0), frames.length - 1);
    var ratio = previewRatio(a);
    return '<div class="drawer-media" style="aspect-ratio: ' + ratio + '">' +
      T.media(frameAssetOf(a, frames[idx], idx), { large: true }) + '</div>' +
      '<div class="drawer-preview-foot">' + esc(a.ext) + ' · ' + esc(a.dims) + ' · ' + D.formatBytes(a.bytes) +
      (frames.length > 1 ? ' · 第 ' + (idx + 1) + ' / ' + frames.length + ' 张' : '') + '</div>' +
      (frames.length > 1 ? frameStripHTML(a, frames, idx) : '');
  }

  // 切帧只重画媒体块，左栏的描述/提示词/正文不受影响。
  function paintPreview(a) {
    var host = els.drawerBody.querySelector('.drawer-preview');
    if (!host) return;
    host.innerHTML = previewHTML(a);
  }

  // 整理技能：默认选中集合绑定的那个；改只影响这一次，不改绑定（绑定在设置里）。
  function tidySkillPicker(a) {
    var list = (S.skills().skills || []).filter(function (s) { return s.kind !== 'decompose'; });
    var bound = S.skillFor(a.collection || '', 'tidy');
    var known = list.some(function (s) { return s.id === bound; });
    if (!list.length && !bound) return ''; // 没有技能就别多一个只有「基础规则」的下拉
    // 绑定的技能文件没了：默认落回基础规则。下拉值会被显式发出去，选着缺失项就等于每次整理都被 400 挡下。
    var current = known ? bound : '';
    return '<select class="skill-pick" data-tidy-skill aria-label="本次整理技能" title="本次整理用哪个技能；集合默认在设置 → 技能里改">' +
      '<option value=""' + (current ? '' : ' selected') + '>基础规则</option>' +
      list.map(function (s) {
        return '<option value="' + esc(s.id) + '"' + (s.id === current ? ' selected' : '') + '>' + esc(s.name) + '</option>';
      }).join('') +
      (bound && !known ? '<option value="' + esc(bound) + '" disabled>' + esc(bound) + '（缺失）</option>' : '') +
      '</select>';
  }

  function drawerHTML(a) {
    var on = S.isFavorite(a.id);
    var inTrash = S.isTrash(a.id);
    var colorKey = D.colorOf(a);

    // 描述、提示词、正文跟封面走：左栏一列到底，右栏只留元数据一类。
    var text = '<div class="drawer-side">';
    text += '<section><div class="sec-title"><span>描述</span><span class="editable-hint">点击编辑</span></div>' +
      '<p class="note editable" data-edit="desc" role="button" tabindex="0" aria-label="编辑描述">' + (a.desc ? esc(a.desc) : '<span class="is-empty">补充一句说明，方便以后检索</span>') + '</p></section>';

    if (a.prompt) {
      text += '<section><div class="sec-title"><span>提示词</span>' +
        '<span class="sec-actions">' +
          '<button class="btn btn-ghost btn-sm" type="button" data-action="copy-prompt">复制</button>' +
          '<button class="btn btn-ghost btn-sm" type="button" data-action="decompose-prompt">' +
            (a.promptDecomposed ? '重新拆解' : '拆解') + '</button>' +
        '</span></div>' +
        '<div class="text-block mono">' + esc(a.prompt) + '</div></section>';
    }

    // 拆解版：和提示词原文并存的另一版，默认收起，点标题展开。
    if (a.promptDecomposed) {
      var decomposedOpen = !!state.decomposeOpen;
      text += '<section><div class="sec-title">' +
        '<button class="sec-toggle" type="button" data-action="toggle-decomposed" aria-expanded="' + decomposedOpen + '">' +
          '<span aria-hidden="true">' + (decomposedOpen ? '▾' : '▸') + '</span>' +
          '<span>拆解版</span>' +
          '<span class="sec-count">' + a.promptDecomposed.length + ' 字</span>' +
        '</button>' +
        '<span class="sec-actions"><button class="btn btn-ghost btn-sm" type="button" data-action="copy-decomposed">复制</button></span>' +
        '</div>' +
        (decomposedOpen ? '<div class="md-block">' + MD.toHTML(a.promptDecomposed) + '</div>' : '') +
        '</section>';
    }

    // 整理版：和正文并存的另一版，默认收起，点标题展开。
    if (a.bodyClean) {
      var tidyOpen = !!state.tidyOpen;
      text += '<section><div class="sec-title">' +
        '<button class="sec-toggle" type="button" data-action="toggle-tidy" aria-expanded="' + tidyOpen + '">' +
          '<span aria-hidden="true">' + (tidyOpen ? '▾' : '▸') + '</span>' +
          '<span>整理版</span>' +
          '<span class="sec-count">' + a.bodyClean.length + ' 字</span>' +
        '</button>' +
        '<span class="sec-actions"><button class="btn btn-ghost btn-sm" type="button" data-action="copy-tidy">复制</button></span>' +
        '</div>' +
        (tidyOpen ? '<div class="md-block">' + MD.toHTML(a.bodyClean) + '</div>' : '') +
        '</section>';
    }

    // 正文：原文才是可编辑、可检索的那个字段。没有框了，可点靠标题的提示说清。
    text += '<section><div class="sec-title"><span>正文<span class="editable-hint"> · 点击编辑</span></span>' +
      '<span class="sec-actions">' +
        (a.body ? '<button class="btn btn-ghost btn-sm" type="button" data-action="copy-body">复制</button>' : '') +
        (a.body ? tidySkillPicker(a) : '') +
        (a.body ? '<button class="btn btn-ghost btn-sm" type="button" data-action="tidy-body">' + (a.bodyClean ? '重新整理' : 'LLM 整理') + '</button>' : '') +
      '</span></div>' +
      (a.body
        ? '<div class="text-block editable" data-edit="body" role="button" tabindex="0" aria-label="编辑正文">' + esc(a.body) + '</div>'
        : '<p class="note editable" data-edit="body" role="button" tabindex="0" aria-label="编辑正文">' +
          '<span class="is-empty">粘贴转录或正文，便于全文检索</span></p>') +
      '</section>';
    text += '</div>';

    var html = '<div class="drawer-left"><div class="drawer-preview">' + previewHTML(a) + '</div>' + text + '</div>' +
      '<div class="drawer-info">';
    html += '<div class="drawer-actions">' +
      '<button class="btn btn-primary btn-sm" type="button" data-action="download">下载原文件</button>' +
      '<button class="btn btn-secondary btn-sm" type="button" data-action="copy">复制链接</button>' +
      '<button class="btn btn-secondary btn-sm" type="button" data-action="copy-path" title="复制原始文件在磁盘上的完整路径">复制文件地址</button>' +
      '<button class="btn btn-secondary btn-sm" type="button" data-action="fav" aria-pressed="' + on + '">' + ICON.star + (on ? '已收藏' : '收藏') + '</button>' +
      (inTrash ? '<button class="btn btn-secondary btn-sm" type="button" data-action="restore">恢复到素材库</button>' : '') +
      '</div>';

    if (a.status === 'error') {
      html += '<div class="detail-foot-note" style="border-color:color-mix(in oklch, var(--danger) 40%, var(--border));">' + ICON.alert +
        '<span style="flex:1;color:var(--muted);">预览生成失败，原始文件完整。可以重新生成缩略图。</span>' +
        '<button class="btn btn-ghost btn-sm" type="button" data-action="retry">重试</button></div>';
    } else if (a.status === 'processing') {
      html += '<div class="detail-foot-note">' + ICON.info +
        '<span style="flex:1;color:var(--muted);">正在转码并生成预览与字幕，完成后会通知你。</span></div>';
    }

    if (colorKey) {
      html += '<section><div class="sec-title"><span>色系</span><span>' + D.colorLabel(colorKey) + '</span></div>' +
        swatchRow(colorKey) + '</section>';
    }

    html += '<section><div class="sec-title"><span>元数据</span>' + statusPill(a) + '</div>' +
      '<dl class="meta-list">' +
        '<dt>类型</dt><dd>' + typeLabel(a.type) + ' · ' + esc(a.ext) + '</dd>' +
        '<dt>集合</dt><dd class="editable" data-edit="collection" role="button" tabindex="0" aria-label="修改集合">' + esc(a.collection || '未分类') + '</dd>' +
        '<dt>尺寸</dt><dd>' + esc(a.dims) + '</dd>' +
        '<dt>大小</dt><dd>' + D.formatBytes(a.bytes) + '</dd>' +
        (D.frameCount(a) > 1 ? '<dt>张数</dt><dd>' + D.frameCount(a) + ' 张</dd>' : '') +
        (a.type === 'video' ? '<dt>时长</dt><dd>' + esc(a.duration || '—') + '</dd>' : '') +
        ((a.type === 'doc' || a.type === 'article') ? '<dt>页数</dt><dd>' + a.pages + ' 页</dd>' : '') +
        '<dt>创建</dt><dd>' + D.fullDate(a.createdAt) + '</dd>' +
        (a.publishedAt ? '<dt>发布</dt><dd>' + D.fullDate(a.publishedAt) + '</dd>' : '') +
        '<dt>评分</dt><dd>' + starRow(a, 'drawer-stars') + '</dd>' +
        '<dt>更新</dt><dd>' + D.fullDate(a.updatedAt) + '</dd>' +
        '<dt>上传者</dt><dd>' + esc(a.author) + '</dd>' +
        '<dt>来源</dt><dd class="editable" data-edit="source" role="button" tabindex="0" aria-label="修改来源">' + sourceHTML(a.source) + '</dd>' +
      '</dl></section>';

    html += '<section><div class="sec-title"><span>标签</span><span>' + a.tags.length + ' 个</span></div><div class="tag-edit" id="tagEdit">' +
      a.tags.map(function (t) {
        return '<span class="tag is-editable" role="button" tabindex="0" data-edit-tag="' + esc(t) + '">' + esc(t) +
          '<button type="button" data-remove-tag="' + esc(t) + '" aria-label="移除标签 ' + esc(t) + '">' + ICON.close + '</button></span>';
      }).join('') +
      '<button class="tag-add" type="button" data-add-tag>+ 标签</button>' +
      '</div></section>';

    html += '<section><div class="sec-title"><span>版本历史</span><span>' + a.version + '</span></div>' +
      versionList(a).map(function (v) {
        return '<div class="version"><span class="vnum">' + v.v + '</span><span class="vnote">' + v.note + '</span><span class="when">' + D.timeAgo(v.when) + '</span></div>';
      }).join('') + '</section>';

    var rel = V.relatedAssets(a);
    html += '<section><div class="sec-title"><span>相关素材</span><span>' + rel.length + ' 项</span></div><div class="related">' +
      rel.map(function (r) {
        return '<button type="button" data-related="' + r.id + '" title="' + esc(r.title) + '">' + T.mini(r) + '<span class="rt">' + esc(r.title) + '</span></button>';
      }).join('') + '</div></section>';

    html += '<a class="btn btn-secondary btn-sm" href="asset-detail.html?id=' + encodeURIComponent(a.id) + '">打开完整详情页</a>';
    html += '</div>';
    return html;
  }

  function renderDrawer(id) {
    var a = findAsset(id);
    if (!a) return;
    // 换素材回到顶部；同一素材重绘（切原文 / 整理版、重新整理）留在原地。
    var keepTop = state.openId === id ? els.drawerBody.scrollTop : 0;
    state.openId = id;
    els.drawerTitle.textContent = a.title;
    els.drawerType.textContent = D.TYPE_META[a.type].en + ' · ' + a.id + ' · ' + a.version;
    els.drawerBody.innerHTML = drawerHTML(a);
    els.drawerBody.scrollTop = keepTop;

    var list = currentList();
    var idx = -1;
    for (var i = 0; i < list.length; i++) if (list[i].id === id) idx = i;
    els.drawerPrev.disabled = idx <= 0;
    els.drawerNext.disabled = idx === -1 || idx >= list.length - 1;
    if (els.drawer.classList.contains('is-open')) placeDrawer(drawerAnchor);
  }

  // 抽屉内的连续浏览：沿用当前筛选与排序，不离开上下文。
  function currentList() {
    // 从来源素材列表点开的：上一项/下一项留在这批素材里，不串到素材库。
    if (watch.nav) return watch.nav;
    var base = baseList();
    return sortList(base.filter(function (a) { return state.type === 'all' || a.type === state.type; }));
  }

  function stepDrawer(offset) {
    if (!state.openId) return;
    var list = currentList();
    var idx = -1;
    for (var i = 0; i < list.length; i++) if (list[i].id === state.openId) idx = i;
    if (idx === -1) return;
    var next = list[idx + offset];
    if (next) openDrawer(next.id, rowFor(next.id));
  }

  // 宽面板定位：先试卡片右侧，再试左侧；两边都放不下就在视口内水平居中、与卡片顶部对齐。
  function placeDrawer(anchor) {
    var margin = 12;
    var vw = window.innerWidth;
    var vh = window.innerHeight;
    if (anchor && !anchor.isConnected && state.openId) anchor = rowFor(state.openId);
    var width = Math.min(880, vw - margin * 2);
    els.drawer.style.width = width + 'px';
    els.drawer.style.maxHeight = Math.min(vh - margin * 2, 780) + 'px';

    var rect = anchor && anchor.getBoundingClientRect ? anchor.getBoundingClientRect() : null;
    if (rect && (rect.bottom < 0 || rect.top > vh)) rect = null;

    var left;
    var top;
    var wide = vw >= 900;
    if (rect && rect.width && wide && rect.right + margin + width <= vw - margin) {
      left = rect.right + margin;
      top = rect.top;
    } else if (rect && rect.width && wide && rect.left - margin - width >= margin) {
      left = rect.left - margin - width;
      top = rect.top;
    } else if (rect && rect.width && wide) {
      left = (vw - width) / 2;
      top = rect.top;
    } else {
      left = (vw - width) / 2;
      top = Math.max(margin, (vh - Math.min(vh - margin * 2, 720)) / 2);
    }
    left = Math.max(margin, Math.min(left, vw - margin - width));
    top = Math.max(margin, top);
    els.drawer.style.left = Math.round(left) + 'px';
    els.drawer.style.top = Math.round(top) + 'px';

    // 按真实高度回夹，避免面板从底部溢出
    var h = els.drawer.offsetHeight;
    top = Math.max(margin, Math.min(top, vh - margin - h));
    els.drawer.style.top = Math.round(top) + 'px';
    els.drawer.style.transformOrigin = 'top center';
  }

  function openDrawer(id, anchor) {
    var a = findAsset(id);
    if (!a) return;
    if (!els.drawer.classList.contains('is-open')) lastFocus = document.activeElement;
    drawerAnchor = anchor || document.querySelector('[data-id="' + id + '"]');
    state.frame = 0;
    state.tidyOpen = false;
    state.decomposeOpen = false;
    renderDrawer(id);
    // 提示词与正文不在首屏快照里，点开时补一次（列表不传，见 /api/bootstrap）。
    if (!('prompt' in a) || !('body' in a)) {
      S.detail(id).then(function () { if (state.openId === id) renderDrawer(id); }).catch(function () {});
    }
    els.drawer.inert = false;
    els.drawer.classList.add('is-open');
    els.drawer.setAttribute('aria-hidden', 'false');
    placeDrawer(drawerAnchor);
    $('#drawerClose').focus();
  }

  function closeDrawer() {
    els.drawer.classList.remove('is-open');
    els.drawer.classList.remove('is-over-modal');
    els.drawer.setAttribute('aria-hidden', 'true');
    els.drawer.inert = true;
    state.openId = null;
    drawerAnchor = null;
    if (lastFocus && document.contains(lastFocus)) lastFocus.focus();
  }

  /* ---------------- 来源素材：监控对象 → 这个来源边界下的素材 ---------------- */

  /** 同一个素材可能同时挂在两个监控对象下（交集视图），所以行要从当前打开的浮层里找。 */
  function rowFor(id) {
    if (els.sourceModal.classList.contains('is-open')) {
      var inside = els.sourceBody.querySelector('[data-id="' + id + '"]');
      if (inside) return inside;
    }
    return document.querySelector('[data-id="' + id + '"]');
  }

  function sourceRowHtml(a, cols) {
    return '<div class="list-row" data-id="' + a.id + '" role="row">' +
      '<button class="row-open" type="button" data-open="' + a.id + '" aria-label="查看 ' + esc(a.title) + ' 的详情"></button>' +
      '<span class="list-check"></span>' +
      T.media(a) +
      '<div class="list-name list-title-col"><strong>' + esc(a.title) + '</strong>' +
        '<span>' + esc(typeLabel(a.type) + (a.ext ? ' · ' + a.ext : '')) + '</span></div>' +
      cols.map(function (k) { return colCell(a, k); }).join('') +
      '<span class="list-fav"></span>' +
    '</div>';
  }

  function renderSourceList() {
    if (!watch.target || !els.sourceModal.classList.contains('is-open')) return;
    var list = V.sortAssets(watch.assets, watch.sort, watch.sortDir);
    watch.nav = list;
    var shown = list.slice(0, watch.limit);
    els.sourceSub.textContent = (watch.target.collection ? watch.target.collection + ' · ' : '') + list.length + ' 条素材';
    els.sourceBody.innerHTML = list.length
      ? '<div class="asset-list" role="table" aria-label="来源素材列表">' + listHeadHtml(state.columns, watch) +
        shown.map(function (a) { return sourceRowHtml(a, state.columns); }).join('') + '</div>'
      : '<p class="source-empty">这个来源边界下还没有素材。巡检导入后会出现在这里。</p>';
    els.sourceFoot.innerHTML = list.length
      ? '<span>已显示 <span class="num">' + shown.length + '</span> / <span class="num">' + list.length + '</span> 项 · 按' +
        esc(SORT_LABEL[watch.sort] || watch.sort) + (watch.sortDir === 'asc' ? ' · 升序' : ' · 降序') + '</span>' +
        (shown.length < list.length
          ? '<button class="btn btn-secondary btn-sm" type="button" id="sourceLoadMore">显示更多（还有 ' + (list.length - shown.length) + ' 项）</button>'
          : '<span></span>')
      : '<span></span>';
  }

  /** 接口只回 id：素材本体取自已加载的全量快照。快照落后于刚跑完的巡检时整份重拉一次。 */
  function fillSourceList(retried) {
    watch.assets = watch.ids.map(function (id) { return S.byId(id); }).filter(Boolean);
    if (watch.assets.length < watch.ids.length && !retried) {
      return S.resync().then(function () { fillSourceList(true); });
    }
    renderSourceList();
  }

  function openSourceList(target) {
    watch.target = target;
    watch.ids = [];
    watch.assets = [];
    watch.nav = null;
    watch.sort = 'published';
    watch.sortDir = 'desc';
    watch.limit = PAGE;
    els.sourceTitle.textContent = target.name || target.sourceId || '来源素材';
    els.sourceSub.textContent = '读取中…';
    els.sourceBody.innerHTML = '<p class="source-empty">读取来源素材…</p>';
    els.sourceFoot.innerHTML = '<span></span>';
    els.sourceColList.innerHTML = colOptions();
    lastFocus = document.activeElement;
    els.sourceModal.inert = false;
    els.sourceModal.classList.add('is-open');
    els.sourceModal.setAttribute('aria-hidden', 'false');
    els.modalScrim.classList.add('is-open');
    els.sourceClose.focus();
    fetch('/api/watch/' + encodeURIComponent(target.id) + '/assets')
      .then(function (res) {
        return res.json().then(function (body) {
          if (!res.ok) throw new Error((body && body.error) || ('HTTP ' + res.status));
          return body;
        });
      })
      .then(function (body) { watch.ids = body.ids || []; fillSourceList(false); })
      .catch(function (err) {
        els.sourceBody.innerHTML = '<p class="source-empty">读取失败：' + esc(err && err.message || '未知错误') + '</p>';
      });
  }

  function closeSourceList() {
    els.sourceModal.classList.remove('is-open');
    els.sourceModal.setAttribute('aria-hidden', 'true');
    els.sourceModal.inert = true;
    els.modalScrim.classList.remove('is-open');
    watch.target = null;
    watch.nav = null;
    if (els.drawer.classList.contains('is-open')) closeDrawer();
    if (lastFocus && document.contains(lastFocus)) lastFocus.focus();
  }

  // monitor.js 只需要一个入口：点开卡片 → 看这个来源的素材。
  window.AtlasWatchDetail = { open: openSourceList, close: closeSourceList };

  /* ---------------- 内联编辑 ---------------- */

  function startDrawerEdit(node, field) {
    var a = findAsset(state.openId);
    if (!a || node.querySelector('input, textarea, select')) return;
    if (field === 'collection') return startCollectionPick(node, a);

    var multiline = field === 'desc' || field === 'body';
    var input = document.createElement(multiline ? 'textarea' : 'input');
    input.className = 'inline-edit';
    input.value = a[field] || '';
    input.setAttribute('aria-label', field === 'title' ? '素材标题' : field === 'desc' ? '素材描述' : field === 'body' ? '素材正文' : '素材来源');
    if (field === 'source') input.placeholder = '来源链接或说明，留空表示无来源';
    if (field === 'body') input.placeholder = '粘贴转录或正文';
    node.innerHTML = '';
    node.appendChild(input);
    input.focus();
    if (!multiline) input.select();

    var done = false;
    function commit(save) {
      if (done) return;
      done = true;
      if (save) {
        var raw = input.value.trim();
        var patch = {};
        if (field === 'title') patch.title = raw || a.title;
        else if (field === 'desc') patch.desc = raw;
        else if (field === 'body') {
          patch.body = raw;
          // 补上正文就等于补上了解读：状态从「仅索引」升回「已就绪」。
          if (raw && a.status === 'index-only') patch.status = 'ready';
        }
        else patch.source = raw || null;
        if (S.update(a.id, patch)) {
          toast(field === 'source' && !raw ? '已清空来源' : '已保存');
          if (field === 'title' || field === 'desc' || field === 'body') render();
        }
      }
      if (state.openId) renderDrawer(a.id);
    }

    input.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); commit(false); return; }
      if (e.key === 'Enter' && (!multiline || e.metaKey || e.ctrlKey)) { e.preventDefault(); e.stopPropagation(); commit(true); }
    });
    input.addEventListener('blur', function () { commit(true); });
  }

  function startCollectionPick(node, a) {
    var select = document.createElement('select');
    select.className = 'inline-edit';
    select.setAttribute('aria-label', '所属集合');
    select.innerHTML = '<option value="">未分类</option>' + D.COLLECTIONS.map(function (c) {
      return '<option value="' + esc(c.name) + '"' + (a.collection === c.name ? ' selected' : '') + '>' + esc(c.name) + '</option>';
    }).join('');
    node.innerHTML = '';
    node.appendChild(select);
    select.focus();

    var done = false;
    select.addEventListener('change', function () {
      if (done) return;
      done = true;
      S.update(a.id, { collection: select.value || '' });
      toast(select.value ? '已归类到「' + select.value + '」' : '已移出集合，进入未分类');
      render();
      renderDrawer(a.id);
    });
    select.addEventListener('blur', function () { if (!done) renderDrawer(a.id); });
    select.addEventListener('keydown', function (e) { if (e.key === 'Escape') { done = true; renderDrawer(a.id); } });
  }

  function removeTag(id, tag) {
    if (!S.removeTag(id, tag)) return;
    renderDrawer(id);
    render();
    toast('已移除标签「' + tag + '」');
  }

  /* ---------------- 集合管理（新建 / 重命名 / 排序 / 删除） ---------------- */  /* ---------------- 集合管理（新建 / 重命名 / 排序 / 删除） ---------------- */

  function renderCollectionNav() {
    var box = els.sideCollections;
    if (!box) return;
    var list = D.COLLECTIONS || [];
    var limit = state.collectionsExpanded ? list.length : 20;
    var html = list.slice(0, limit).map(function (c) {
      var active = state.collection === c.name && !state.smartId;
      return '<button class="side-link' + (active ? ' is-active' : '') + '" data-collection="' + esc(c.name) + '" type="button">' +
        '<span class="dot ' + c.dot + '"></span>' + esc(c.name) +
        '<span class="side-count">' + S.collectionCount(c.name) + '</span></button>';
    }).join('');
    if (!state.collectionsExpanded && list.length > 20) {
      html += '<button class="side-link" id="moreCollections" type="button">显示全部（' + list.length + '）</button>';
    }
    if (!list.length) html += '<p class="side-empty">还没有集合，点「管理」新建一个</p>';
    box.innerHTML = html;
  }

  function openCollections() {
    lastFocus = document.activeElement;
    renderCollectionManager();
    els.collectionModal.inert = false;
    els.collectionModal.classList.add('is-open');
    els.collectionModal.setAttribute('aria-hidden', 'false');
    els.modalScrim.classList.add('is-open');
    els.newCollectionName.focus();
  }

  function closeCollections() {
    els.collectionModal.classList.remove('is-open');
    els.collectionModal.setAttribute('aria-hidden', 'true');
    els.collectionModal.inert = true;
    els.modalScrim.classList.remove('is-open');
    if (lastFocus && document.contains(lastFocus)) lastFocus.focus();
  }

  // 删除集合要二次确认：内嵌 webview 会吞掉 window.confirm（直接返回 false），
  // 所以走「点一次变成确认、10 秒内再点才删」的页内确认。
  var pendingDelete = { name: null, timer: null };

  function renderCollectionManager() {
    var list = D.COLLECTIONS || [];
    if (!list.length) {
      els.collectionList.innerHTML = '<p class="side-empty">还没有集合。</p>';
      return;
    }
    els.collectionList.innerHTML = list.map(function (c, i) {
      return '<div class="coll-row" data-name="' + esc(c.name) + '">' +
        '<span class="dot ' + c.dot + '"></span>' +
        '<input class="coll-name" data-role="rename" value="' + esc(c.name) + '" maxlength="40" aria-label="集合名：' + esc(c.name) + '">' +
        '<span class="coll-count">' + S.collectionCount(c.name) + '</span>' +
        '<button class="icon-btn" type="button" data-move="-1" aria-label="上移 ' + esc(c.name) + '"' + (i === 0 ? ' disabled' : '') + '>↑</button>' +
        '<button class="icon-btn" type="button" data-move="1" aria-label="下移 ' + esc(c.name) + '"' + (i === list.length - 1 ? ' disabled' : '') + '>↓</button>' +
        '<button class="btn btn-ghost btn-sm' + (pendingDelete.name === c.name ? ' is-danger' : '') + '" type="button" data-del="1">' +
          (pendingDelete.name === c.name ? '确认删除' : '删除') + '</button>' +
        '</div>';
    }).join('');
  }

  function moveCollection(name, delta) {
    var names = (D.COLLECTIONS || []).map(function (c) { return c.name; });
    var from = names.indexOf(name);
    var to = from + delta;
    if (from < 0 || to < 0 || to >= names.length) return;
    names.splice(to, 0, names.splice(from, 1)[0]);
    S.reorderCollections(names).then(function () {
      render();
      renderCollectionManager();
    }).catch(function () {});
  }

  /* ---------------- 上传 ---------------- */

  function openUpload() {
    lastFocus = document.activeElement;
    renderPendingFiles();
    // 默认落到当前浏览的集合，没选集合时是「未分类」。
    els.uploadCollection.innerHTML = '<option value="">未分类</option>' +
      D.COLLECTIONS.map(function (c) { return '<option value="' + esc(c.name) + '">' + esc(c.name) + '</option>'; }).join('');
    els.uploadCollection.value = state.collection || '';
    els.uploadModal.inert = false;
    els.uploadModal.classList.add('is-open');
    els.uploadModal.setAttribute('aria-hidden', 'false');
    els.modalScrim.classList.add('is-open');
    $('#chooseFiles').focus();
  }

  function closeUpload() {
    els.uploadModal.classList.remove('is-open');
    els.uploadModal.setAttribute('aria-hidden', 'true');
    els.uploadModal.inert = true;
    els.modalScrim.classList.remove('is-open');
    if (lastFocus && document.contains(lastFocus)) lastFocus.focus();
  }

  function renderPendingFiles() {
    els.fileList.innerHTML = state.pendingFiles.map(function (f, i) {
      return '<div class="file-row" data-file="' + i + '"><span class="fname">' + esc(f.name) + '</span>' +
        '<span class="fsize">' + D.formatBytes(f.size) + '</span>' +
        '<span class="progress"><span style="width:0%"></span></span></div>';
    }).join('');
    els.startUpload.disabled = state.pendingFiles.length === 0;

    // 多图素材要求一次上传多个帧，服务端第一版只接受一文件一素材（ADR 0004）。
    if (els.mergeUpload) {
      els.mergeUpload.disabled = true;
      els.mergeUpload.checked = false;
    }
  }

  function addFiles(fileList) {
    Array.prototype.slice.call(fileList).forEach(function (f) {
      if (f.size > 2 * 1024 * 1024 * 1024) { toast(f.name + ' 超过 2 GB，已跳过', 'error'); return; }
      state.pendingFiles.push(f);
    });
    renderPendingFiles();
  }

  function startUpload() {
    if (!state.pendingFiles.length) return;
    els.startUpload.disabled = true;
    var files = state.pendingFiles.slice();
    var rows = $$('.file-row', els.fileList);
    var collection = els.uploadCollection.value || '';
    var created = 0;
    var failed = 0;

    var chain = Promise.resolve();
    files.forEach(function (f, i) {
      chain = chain.then(function () {
        return S.addUpload(f, { collection: collection }).then(function () {
          created++;
          var bar = rows[i] && rows[i].querySelector('.progress span');
          if (bar) bar.style.width = '100%';
        }).catch(function (err) {
          failed++;
          toast('上传失败：' + f.name + '（' + (err.message || '未知错误') + '）', 'error');
        });
      });
    });

    return chain.then(function () {
      state.pendingFiles = [];
      els.fileList.innerHTML = '';
      closeUpload();
      state.type = 'all';
      state.scope = 'all';
      state.collection = null;
      state.tags = [];
      state.color = null;
      state.q = '';
      state.smartId = null;
      els.search.value = '';
      render();
      if (state.openId) renderDrawer(state.openId);
      if (!created) {
        if (!failed) toast('上传失败：无法写入素材库', 'error');
        return;
      }
      toast('已入库 ' + created + ' 个素材' + (failed ? '，失败 ' + failed + ' 个' : ''));
    });
  }

  /* ---------------- 素材 Agent ---------------- */

  function seedAgent() {
    if (agentSeeded) return;
    agentSeeded = true;
    els.agentMsgs.innerHTML =
      '<div class="msg"><span class="who">A</span><div class="bubble"><p>我是素材 Agent，可以读取当前素材库的标题、标签、集合、色系与引用记录。</p><p>检索、写配图说明、按主题分组都可以交给我。</p></div></div>';
  }

  function pushMsg(role, text) {
    var div = document.createElement('div');
    div.className = 'msg ' + role;
    div.innerHTML = '<span class="who">' + (role === 'user' ? '林' : 'A') + '</span><div class="bubble"><p>' + esc(text).replace(/\n/g, '</p><p>') + '</p></div>';
    els.agentMsgs.appendChild(div);
    els.agentMsgs.scrollTop = els.agentMsgs.scrollHeight;
  }

  function agentReply(text) {
    var list = baseList();
    var unused = S.assets().filter(function (a) { return a.uses <= 2; }).slice(0, 3);
    var reply;
    if (/未使用|没用|闲置|30 天/.test(text)) {
      reply = '在近 30 天里引用少于 3 次的素材有 ' + unused.length + ' 项：\n' +
        unused.map(function (a) { return '· ' + a.title + '（' + a.uses + ' 次）'; }).join('\n') +
        '\n要我新建一个「待清理」智能文件夹把它们放进去吗？';
    } else if (/说明|配图|文案|描述/.test(text)) {
      var imgs = list.filter(function (a) { return a.type === 'image'; });
      reply = '当前范围有 ' + imgs.length + ' 项图片。我可以为每张图写 40 字以内的配图说明，并给出 2–3 个建议标签。\n先从「' + (imgs[0] ? imgs[0].title : '品牌主视觉') + '」开始？';
    } else if (/颜色|色系|配色/.test(text)) {
      var byColor = {};
      list.forEach(function (a) { var k = D.colorOf(a); byColor[k] = (byColor[k] || 0) + 1; });
      reply = '当前范围的色系分布：\n' + Object.keys(byColor).map(function (k) { return '· ' + D.colorLabel(k) + ' ' + byColor[k] + ' 项'; }).join('\n') +
        '\n点筛选条上的「颜色」可以只看其中一种。';
    } else if (/分组|主题|整理|分类/.test(text)) {
      var counts = {};
      list.forEach(function (a) { var k = a.collection || '未分类'; counts[k] = (counts[k] || 0) + 1; });
      reply = '当前范围可以按集合重新归并为：\n' +
        Object.keys(counts).map(function (k) { return '· ' + k + ' ' + counts[k] + ' 项'; }).join('\n') +
        '\n也可以改成按「用途」分组：封面 / 配图 / 模板 / 归档。你更想按哪种？';
    } else {
      reply = '收到。当前上下文是「' + scopeTitle() + '」共 ' + list.length + ' 项素材。\n我可以做三件事：检索与定位、写配图说明、按主题或色系重新分组。你想先做哪件？';
    }
    pushMsg('agent', reply);
  }

  function sendAgent(text) {
    var v = String(text || '').trim();
    if (!v) return;
    seedAgent();
    pushMsg('user', v);
    els.agentInput.value = '';
    setTimeout(function () { agentReply(v); }, 620);
  }

  function openAgent() {
    seedAgent();
    els.agentPanel.hidden = false;
    els.agentFab.setAttribute('aria-expanded', 'true');
    els.agentInput.focus();
  }

  function closeAgent() {
    els.agentPanel.hidden = true;
    els.agentFab.setAttribute('aria-expanded', 'false');
  }

  /* ---------------- 主题 / 视图偏好 ---------------- */

  function setTheme(theme) {
    document.documentElement.setAttribute('data-theme', theme);
    try { localStorage.setItem('atlas:theme', theme); } catch (e) {}
    var btn = $('#themeToggle');
    btn.setAttribute('aria-pressed', theme === 'light' ? 'true' : 'false');
    btn.setAttribute('aria-label', theme === 'light' ? '切换到深色主题' : '切换到浅色主题');
    btn.innerHTML = theme === 'light'
      ? '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><path d="M20 14.5A8.5 8.5 0 0 1 9.5 4a8.5 8.5 0 1 0 10.5 10.5Z"/></svg>'
      : '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><circle cx="12" cy="12" r="4"/><path d="M12 3v2M12 19v2M3 12h2M19 12h2M5.6 5.6l1.4 1.4M17 17l1.4 1.4M18.4 5.6L17 7M7 17l-1.4 1.4"/></svg>';
  }

  function setView(view) {
    state.view = view;
    try { localStorage.setItem('atlas:view', view); } catch (e) {}
    render();
  }

  function setDensity(d) {
    state.density = d;
    try { localStorage.setItem('atlas:density', d); } catch (e) {}
    render();
  }

  /** 列选择用的复选清单：固定按 LIST_COLUMN_ORDER 排（顺序靠拖列头改，不靠清单）。 */
  function colOptions() {
    return LIST_COLUMN_ORDER.map(function (k) {
      return '<label class="check-row"><input type="checkbox" data-col="' + k + '"' +
        (state.columns.indexOf(k) !== -1 ? ' checked' : '') + '>' + LIST_COLUMNS[k].label + '</label>';
    }).join('');
  }

  /** 勾选结果 → 新的列顺序：已显示的保持用户拖出来的顺序，新勾上的按 canonical 顺序追加到末尾。 */
  function columnsFromChecks(root) {
    var on = {};
    $$('input[data-col]', root).forEach(function (b) { on[b.getAttribute('data-col')] = b.checked; });
    var keep = state.columns.filter(function (k) { return on[k]; });
    var add = LIST_COLUMN_ORDER.filter(function (k) { return on[k] && state.columns.indexOf(k) === -1; });
    setColumns(keep.concat(add));
  }

  function setColumns(cols) {
    state.columns = cols.filter(function (k, i) { return LIST_COLUMNS[k] && cols.indexOf(k) === i; });
    try { localStorage.setItem(COLUMNS_KEY, JSON.stringify(state.columns)); } catch (e) {}
    render();
    renderSourceList();
  }

  function closeSidebar() {
    els.sidebar.classList.remove('is-open');
    els.sidebarScrim.classList.remove('is-open');
    els.navToggle.setAttribute('aria-expanded', 'false');
  }

  /* ---------------- 事件绑定 ---------------- */

  function bind() {
    els.results.addEventListener('click', function (e) {
      var tagBtn = e.target.closest('[data-filter-tag]');
      if (tagBtn) {
        // 点卡片标签 = 追加/取消该标签，不动当前集合（标签是"是什么"，集合是"在哪"）。
        e.stopPropagation();
        toggleTag(tagBtn.getAttribute('data-filter-tag'));
        render();
        return;
      }
      var check = e.target.closest('[data-check]');
      if (check) { toggleSelect(check.getAttribute('data-check')); return; }
      var rate = e.target.closest('[data-rate]');
      if (rate) { rateAsset(rate); return; }
      var fav = e.target.closest('[data-fav]');
      if (fav) { toggleFavorite(fav.getAttribute('data-fav')); return; }
      var open = e.target.closest('[data-open]');
      if (open) { openDrawer(open.getAttribute('data-open'), open.closest('[data-id]') || open); return; }
      var clear = e.target.closest('[data-clear]');
      if (clear) { clearFilters(); return; }
    });

    $$('.side-link[data-scope]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        state.scope = btn.getAttribute('data-scope');
        state.collection = null;
        state.tags = [];
        state.color = null;
        state.smartId = null;
        closeSidebar();
        render();
      });
    });

    els.sideCollections.addEventListener('click', function (e) {
      if (e.target.closest('#moreCollections')) {
        state.collectionsExpanded = true;
        renderCollectionNav();
        return;
      }
      var btn = e.target.closest('[data-collection]');
      if (!btn) return;
      var c = btn.getAttribute('data-collection');
      state.collection = state.collection === c ? null : c;
      state.scope = 'all';
      state.tags = [];
      state.smartId = null;
      closeSidebar();
      render();
    });

    els.search.addEventListener('input', function () {
      state.q = els.search.value.trim();
      state.smartId = null;
      clearTimeout(searchTimer);
      searchTimer = setTimeout(function () {
        var q = state.q;
        if (q.length < 2) { state.promptHits = null; render(); return; }
        fetch('/api/search?q=' + encodeURIComponent(q))
          .then(function (res) { return res.ok ? res.json() : { ids: [] }; })
          .then(function (data) {
            if (state.q !== q) return; // 已经改成别的词了
            var hits = Object.create(null);
            (data.ids || []).forEach(function (id) { hits[id] = true; });
            state.promptHits = hits;
            render();
          })
          .catch(function () { state.promptHits = null; render(); });
      }, 120);
    });

    els.sort.addEventListener('change', function () {
      state.sort = els.sort.value;
      // 换字段回到该字段的自然方向（名称 A–Z、时间与数值从大到新/小）。
      state.sortDir = V.SORT_DEFAULT_DIR[state.sort] || 'desc';
      render();
    });

    els.sortDir.addEventListener('click', function () {
      state.sortDir = state.sortDir === 'asc' ? 'desc' : 'asc';
      render();
    });

    els.viewGrid.addEventListener('click', function () { setView('grid'); });
    els.viewAuto.addEventListener('click', function () { setView('auto'); });
    els.viewList.addEventListener('click', function () { setView('list'); });
    els.colList.innerHTML = colOptions();

    els.colBtn.addEventListener('click', function (e) {
      e.stopPropagation();
      var open = els.colPop.hidden;
      closePops();
      els.colPop.hidden = !open;
      els.colBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
    });
    els.colPop.addEventListener('click', function (e) { e.stopPropagation(); });
    els.colPop.addEventListener('change', function (e) {
      if (!e.target.closest('input[data-col]')) return;
      columnsFromChecks(els.colPop);
    });

    // 列表头：点列排序、拖列换位。素材库和来源素材浮层各绑一次，各自的状态互不干扰。
    bindListHead(els.results, {
      columns: function () { return state.columns; },
      sort: function (field) { applyHeadSort(state, field); render(); },
      order: function (cols) { setColumns(cols); }
    });

    els.sourceBody.addEventListener('click', function (e) {
      var open = e.target.closest('[data-open]');
      if (!open) return;
      // 抽屉层级比浮层低，标记一下把它抬到浮层上面。
      els.drawer.classList.add('is-over-modal');
      openDrawer(open.getAttribute('data-open'), open.closest('[data-id]'));
    });
    els.sourceFoot.addEventListener('click', function (e) {
      if (!e.target.closest('#sourceLoadMore')) return;
      watch.limit += PAGE;
      renderSourceList();
    });
    els.sourceClose.addEventListener('click', closeSourceList);
    els.sourceColBtn.addEventListener('click', function (e) {
      e.stopPropagation();
      var open = els.sourceColPop.hidden;
      closePops();
      els.sourceColPop.hidden = !open;
      els.sourceColBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
    });
    els.sourceColPop.addEventListener('click', function (e) { e.stopPropagation(); });
    els.sourceColPop.addEventListener('change', function (e) {
      if (!e.target.closest('input[data-col]')) return;
      columnsFromChecks(els.sourceColPop);
    });
    bindListHead(els.sourceBody, {
      columns: function () { return state.columns; },
      sort: function (field) { applyHeadSort(watch, field); renderSourceList(); },
      order: function (cols) { setColumns(cols); }
    });

    els.densityBtns.forEach(function (b) {
      b.addEventListener('click', function () { setDensity(b.getAttribute('data-density')); });
    });

    // 标签面板（常驻在条件栏下方，不再有开合）
    els.tagBand.addEventListener('click', function (e) {
      if (e.target.closest('[data-tag-external]')) {
        state.tagShowExternal = !state.tagShowExternal;
        render();
        return;
      }
      var clearLayerBtn = e.target.closest('[data-clear-layer]');
      if (clearLayerBtn) {
        clearLayer(clearLayerBtn.getAttribute('data-clear-layer'));
        render();
        return;
      }
      var virtualBtn = e.target.closest('[data-virtual]');
      if (virtualBtn) {
        toggleNoTag(virtualBtn.getAttribute('data-virtual'));
        render();
        return;
      }
      var opt = e.target.closest('[data-rail="tag"]');
      if (!opt) return;
      var value = opt.getAttribute('data-value') || null;
      // 多选：空值 = 清空；否则切换。重渲染后焦点回到同一个 chip。
      if (!value) {
        state.tags = [];
        state.noTag.A = false;
        state.noTag.D = false;
      } else toggleTag(value);
      render();
      var again = els.tagBand.querySelector('[data-rail="tag"][data-value="' + (window.CSS && CSS.escape ? CSS.escape(value) : value) + '"]');
      if (again) again.focus();
    });

    // 筛选条件条
    Object.keys(els.cond).forEach(function (kind) {
      els.cond[kind].btn.addEventListener('click', function (e) {
        e.stopPropagation();
        toggleCond(kind);
      });
      els.cond[kind].pop.addEventListener('click', function (e) {
        e.stopPropagation();
        var opt = e.target.closest('[data-rail]');
        if (!opt) return;
        var value = opt.getAttribute('data-value') || null;
        if (kind === 'type') state.type = value || 'all';
        if (kind === 'color') state.color = state.color === value ? null : value;
        if (kind === 'collection') state.collection = state.collection === value ? null : value;
        if (kind === 'status') state.filters.status = state.filters.status === value ? null : value;
        state.smartId = null;
        closePops();
        render();
      });
    });

    // 标签面板键盘导航（↑↓ / ←→ 移动）。
    els.tagBand.addEventListener('keydown', function (e) {
      var opts = $$('[data-rail="tag"]', els.tagBand);
      if (!opts.length) return;
      var i = opts.indexOf(document.activeElement);
      if (e.key === 'ArrowDown' || e.key === 'ArrowRight') { e.preventDefault(); opts[Math.min(opts.length - 1, i + 1)].focus(); }
      else if (e.key === 'ArrowUp' || e.key === 'ArrowLeft') { e.preventDefault(); opts[Math.max(0, i - 1)].focus(); }
    });

    els.favFilter.addEventListener('click', function () {
      state.filters.fav = !state.filters.fav;
      state.smartId = null;
      render();
    });

    // 「+ 筛选」折叠标签面板，给网格腾高度；折叠不改变筛选状态。
    els.filterToggle.addEventListener('click', function () {
      var willOpen = els.tagBand.hidden;
      els.tagBand.hidden = !willOpen;
      els.filterToggle.textContent = willOpen ? '− 筛选' : '+ 筛选';
      els.filterToggle.setAttribute('aria-expanded', willOpen ? 'true' : 'false');
    });

    document.addEventListener('click', function (e) {
      if (!e.target.closest('.cond')) closePops();
    });

    // 选择条上的批量星级：一次点击把选中的全部设成 N 分（0 分走「清除评分」）。
    els.selStars.innerHTML = [1, 2, 3, 4, 5].map(function (n) {
      return '<button class="star" type="button" data-bulk-rate="' + n + '" aria-label="全部设为 ' + n + ' 星">' + ICON.star + '</button>';
    }).join('');
    els.selStars.addEventListener('mouseover', function (e) {
      var star = e.target.closest('[data-bulk-rate]');
      if (!star) return;
      var n = Number(star.getAttribute('data-bulk-rate')) || 0;
      Array.prototype.forEach.call(els.selStars.children, function (s, i) { s.classList.toggle('is-lit', i < n); });
    });
    els.selStars.addEventListener('mouseleave', function () {
      Array.prototype.forEach.call(els.selStars.children, function (s) { s.classList.remove('is-lit'); });
    });

    /** 批量写同一个值：先改本地、失败的那几条回滚，toast 明说条数，不假装成功。 */
    function bulkApply(patch, label) {
      var ids = selectedIds();
      if (!ids.length) return;
      S.setMany(ids, patch).then(function (data) {
        var failed = (data && data.failed) || [];
        var msg = '已' + label + ' ' + ids.length + ' 项';
        toast(failed.length ? msg + '，' + failed.length + ' 项没写进去' : msg, failed.length ? 'error' : 'star');
        state.selected = {};
        render();
      }).catch(function (err) { toast(err.message, 'error'); });
    }

    els.selectAllBtn.addEventListener('click', function () {
      var page = state.shownIds || [];
      var allOn = page.length > 0 && page.every(function (id) { return !!state.selected[id]; });
      state.selected = {};
      if (!allOn) page.forEach(function (id) { state.selected[id] = true; });
      render();
    });

    els.selStars.addEventListener('click', function (e) {
      var star = e.target.closest('[data-bulk-rate]');
      if (star) bulkApply({ rating: Number(star.getAttribute('data-bulk-rate')) }, '评分');
    });

    $('#selRateClear').addEventListener('click', function () {
      bulkApply({ rating: 0 }, '清除评分');
    });

    $('#selFavorite').addEventListener('click', function () {
      bulkApply({ favorite: true }, '收藏');
    });

    $('#selUnfavorite').addEventListener('click', function () {
      bulkApply({ favorite: false }, '取消收藏');
    });

    $('#selRestore').addEventListener('click', function () {
      var ids = selectedIds();
      if (!ids.length) return;
      S.restore(ids);
      toast('已恢复 ' + ids.length + ' 项素材');
      state.selected = {};
      render();
    });

    $('#selClear').addEventListener('click', function () {
      state.selected = {};
      render();
    });

    $('#selDownload').addEventListener('click', function () {
      toast('已开始打包下载 ' + selectedIds().length + ' 项素材');
    });

    $('#selRemove').addEventListener('click', function () {
      var ids = selectedIds();
      if (!ids.length) return;
      var trash = state.scope === 'trash';
      if (!window.confirm('把选中的 ' + ids.length + ' 项' + (trash ? '彻底删除' : '移入回收站') + '？')) return;
      if (trash) {
        S.removePermanently(ids);
        toast('已彻底删除 ' + ids.length + ' 项素材');
      } else {
        S.moveToTrash(ids);
        toast('已移入回收站 ' + ids.length + ' 项素材');
      }
      if (state.openId && ids.indexOf(state.openId) !== -1) closeDrawer();
      state.selected = {};
      render();
    });

    $('#themeToggle').addEventListener('click', function () {
      setTheme(document.documentElement.getAttribute('data-theme') === 'light' ? 'dark' : 'light');
    });

    $$('[data-upload]').forEach(function (b) { b.addEventListener('click', openUpload); });
    els.resultsFoot.addEventListener('click', function (e) {
      if (e.target.closest('#loadMore')) { state.limit += PAGE; render(); }
    });
    els.manageCollections.addEventListener('click', openCollections);
    els.collectionClose.addEventListener('click', closeCollections);

    els.collectionCreate.addEventListener('submit', function (e) {
      e.preventDefault();
      var name = els.newCollectionName.value.trim();
      if (!name) return;
      S.createCollection(name).then(function () {
        els.newCollectionName.value = '';
        toast('已新建集合「' + name + '」');
        render();
        renderCollectionManager();
      }).catch(function (err) { toast(err.message, 'error'); });
    });

    els.collectionList.addEventListener('change', function (e) {
      var input = e.target.closest('input.coll-name');
      if (!input) return;
      var row = input.closest('.coll-row');
      var oldName = row.getAttribute('data-name');
      var newName = input.value.trim();
      if (!newName || newName === oldName) { input.value = oldName; return; }
      S.renameCollection(oldName, newName).then(function () {
        row.setAttribute('data-name', newName);
        if (state.collection === oldName) state.collection = newName;
        toast('已重命名为「' + newName + '」');
        render();
        renderCollectionManager();
      }).catch(function (err) {
        input.value = oldName;
        toast(err.message, 'error');
      });
    });

    els.collectionList.addEventListener('click', function (e) {
      var row = e.target.closest('.coll-row');
      if (!row) return;
      var name = row.getAttribute('data-name');
      var move = e.target.closest('[data-move]');
      if (move) { moveCollection(name, Number(move.getAttribute('data-move'))); return; }
      if (!e.target.closest('[data-del]')) return;
      var count = S.collectionCount(name);
      // 页内二次确认：第一次点变成「确认删除」，10 秒内再点才真的删。
      if (pendingDelete.name !== name) {
        pendingDelete.name = name;
        if (pendingDelete.timer) clearTimeout(pendingDelete.timer);
        pendingDelete.timer = setTimeout(function () {
          pendingDelete.name = null;
          renderCollectionManager();
        }, 10000);
        renderCollectionManager();
        toast(count
          ? '再点一次「确认删除」：' + count + ' 项素材会回到未分类，素材本身不删。'
          : '再点一次「确认删除」。（10 秒内有效）');
        return;
      }
      pendingDelete.name = null;
      if (pendingDelete.timer) clearTimeout(pendingDelete.timer);
      S.deleteCollection(name).then(function () {
        if (state.collection === name) state.collection = null;
        toast('已删除集合「' + name + '」');
        render();
        renderCollectionManager();
      }).catch(function (err) { toast(err.message, 'error'); });
    });
    $('#uploadClose').addEventListener('click', closeUpload);
    $('#openSettings').addEventListener('click', function () {
      closeSidebar();
      window.AtlasSettings.open();
    });

    var openMonitor = $('#openMonitor');
    if (openMonitor) {
      openMonitor.addEventListener('click', function () {
        closeSidebar();
        window.AtlasMonitor.open();
      });
    }

    $('#uploadCancel').addEventListener('click', closeUpload);
    els.modalScrim.addEventListener('click', function () {
      if (els.settingsModal.classList.contains('is-open')) window.AtlasSettings.close();
      else if (els.collectionModal.classList.contains('is-open')) closeCollections();
      else if (els.sourceModal.classList.contains('is-open')) closeSourceList();
      else closeUpload();
    });

    $('#chooseFiles').addEventListener('click', function () { $('#fileInput').click(); });
    $('#fileInput').addEventListener('change', function (e) {
      addFiles(e.target.files);
      e.target.value = '';
    });

    var dz = $('#dropzone');
    ['dragenter', 'dragover'].forEach(function (ev) {
      dz.addEventListener(ev, function (e) { e.preventDefault(); dz.classList.add('is-over'); });
    });
    ['dragleave', 'drop'].forEach(function (ev) {
      dz.addEventListener(ev, function (e) { e.preventDefault(); dz.classList.remove('is-over'); });
    });
    dz.addEventListener('drop', function (e) {
      if (e.dataTransfer && e.dataTransfer.files) addFiles(e.dataTransfer.files);
    });

    els.startUpload.addEventListener('click', startUpload);

    els.drawerClose.addEventListener('click', closeDrawer);

    els.drawerTitle.addEventListener('click', function () {
      if (els.drawer.classList.contains('is-open')) startDrawerEdit(els.drawerTitle, 'title');
    });

    els.drawerPrev.addEventListener('click', function () { stepDrawer(-1); });
    els.drawerNext.addEventListener('click', function () { stepDrawer(1); });

    // 评分：hover 预览、键盘 ←/→ 调分、0 清零（卡片与抽屉共用）
    [els.results, els.drawer].forEach(function (root) {
      root.addEventListener('mouseover', starPreview);
      root.addEventListener('mouseout', starPreviewEnd);
      root.addEventListener('keydown', starKeys);
    });

    els.drawerBody.addEventListener('click', function (e) {
      var rate = e.target.closest('[data-rate]');
      if (rate) { rateAsset(rate); return; }
      var action = e.target.closest('[data-action]');
      if (action) {
        var a = findAsset(state.openId);
        if (!a) return;
        var act = action.getAttribute('data-action');
        if (act === 'download') toast('已开始下载 ' + a.title + '.' + a.ext.toLowerCase());
        if (act === 'copy') {
          var url = new URL('asset-detail.html?id=' + encodeURIComponent(a.id), location.href).href;
          copyText(url).then(function (ok) { toast(ok ? '链接已复制' : '复制失败，请手动复制地址栏链接', ok ? 'ok' : 'error'); });
        }
        if (act === 'copy-prompt') {
          copyRaw(a.prompt || '').then(function (ok) { toast(ok ? '提示词已复制' : '复制失败，请手动选择复制', ok ? 'ok' : 'error'); });
        }
        if (act === 'copy-body') {
          copyRaw(a.body || '').then(function (ok) { toast(ok ? '正文已复制' : '复制失败，请手动选择复制', ok ? 'ok' : 'error'); });
        }
        if (act === 'copy-tidy') {
          copyRaw(a.bodyClean || '').then(function (ok) { toast(ok ? '整理版已复制' : '复制失败，请手动选择复制', ok ? 'ok' : 'error'); });
        }
        if (act === 'toggle-tidy') {
          state.tidyOpen = !state.tidyOpen;
          renderDrawer(a.id);
        }
        if (act === 'toggle-decomposed') {
          state.decomposeOpen = !state.decomposeOpen;
          renderDrawer(a.id);
        }
        if (act === 'copy-decomposed') {
          copyRaw(a.promptDecomposed || '').then(function (ok) { toast(ok ? '拆解版已复制' : '复制失败，请手动选择复制', ok ? 'ok' : 'error'); });
        }
        if (act === 'decompose-prompt') {
          action.disabled = true;
          action.textContent = '拆解中…';
          S.decomposePrompt(a.id).then(function (res) {
            a.promptDecomposed = res.promptDecomposed;
            state.decomposeOpen = true;
            toast('已拆解（技能：' + (res.skillName || res.skill) + '）', 'ok');
            renderDrawer(a.id);
          }).catch(function (err) {
            toast(err.message || '拆解失败', 'error');
            renderDrawer(a.id);
          });
        }
        if (act === 'tidy-body') {
          var pick = els.drawerBody.querySelector('[data-tidy-skill]');
          action.disabled = true;
          action.textContent = '整理中…';
          S.tidyBody(a.id, pick ? pick.value : '').then(function (res) {
            a.bodyClean = res.bodyClean;
            state.tidyOpen = true;
            var msg = res.truncated ? '已整理（原文过长，只整理了前几段）' : '已整理';
            if (res.skillName) msg += '（技能：' + res.skillName + '）';
            toast(msg, 'ok');
            renderDrawer(a.id);
            render();
          }).catch(function (err) {
            toast(err.message || '整理失败', 'error');
            renderDrawer(a.id);
          });
        }
        if (act === 'copy-path') {
          copyFilePath(a, action);
        }
        if (act === 'fav') toggleFavorite(a.id);
        if (act === 'retry') {
          S.update(a.id, { status: 'ready', desc: '已重新生成预览。原始文件完整，元数据已恢复。' });
          renderDrawer(a.id);
          render();
          toast('预览已重新生成');
        }
        if (act === 'restore') {
          S.restore([a.id]);
          closeDrawer();
          render();
          toast('已恢复到素材库');
        }
        return;
      }
      var fb = e.target.closest('[data-frame]');
      if (fb) {
        state.frame = Number(fb.getAttribute('data-frame')) || 0;
        var fa = findAsset(state.openId);
        if (fa) paintPreview(fa);
        return;
      }
      var sw = e.target.closest('[data-swatch]');
      if (sw) {
        var key = sw.getAttribute('data-swatch');
        state.color = key;
        state.smartId = null;
        closeDrawer();
        render();
        toast('已按「' + D.colorLabel(key) + '」色系筛选');
        return;
      }
      var edit = e.target.closest('[data-edit]');
      if (edit && !e.target.closest('a')) {
        startDrawerEdit(edit, edit.getAttribute('data-edit'));
        return;
      }
      var rm = e.target.closest('[data-remove-tag]');
      if (rm) { removeTag(state.openId, rm.getAttribute('data-remove-tag')); return; }
      var et = e.target.closest('[data-edit-tag]');
      if (et) {
        var editing = S.byId(state.openId);
        if (!editing) return;
        var tagName = et.getAttribute('data-edit-tag');
        window.AtlasTagEdit.open(et, editing, window.AtlasTagEdit.axisOfTag(editing, tagName), function () {
          renderDrawer(editing.id);
          render();
        });
        return;
      }
      if (e.target.closest('[data-add-tag]')) {
        var adding = S.byId(state.openId);
        if (!adding) return;
        window.AtlasTagEdit.open(e.target.closest('[data-add-tag]'), adding, null, function () {
          renderDrawer(adding.id);
          render();
        });
        return;
      }
      var rel = e.target.closest('[data-related]');
      if (rel) { openDrawer(rel.getAttribute('data-related'), rel); return; }
    });

    els.agentFab.addEventListener('click', function () {
      if (els.agentPanel.hidden) openAgent(); else closeAgent();
    });
    $('#agentClose').addEventListener('click', closeAgent);
    $('#agentForm').addEventListener('submit', function (e) {
      e.preventDefault();
      sendAgent(els.agentInput.value);
    });
    $$('.agent-chips [data-prompt]').forEach(function (b) {
      b.addEventListener('click', function () { sendAgent(b.getAttribute('data-prompt')); });
    });

    els.navToggle.addEventListener('click', function () {
      var open = !els.sidebar.classList.contains('is-open');
      els.sidebar.classList.toggle('is-open', open);
      els.sidebarScrim.classList.toggle('is-open', open);
      els.navToggle.setAttribute('aria-expanded', open ? 'true' : 'false');
    });
    els.sidebarScrim.addEventListener('click', closeSidebar);

    window.addEventListener('resize', function () {
      if (els.drawer.classList.contains('is-open')) placeDrawer(drawerAnchor);
      if (state.view !== 'auto') return;
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(render, 160);
    });

    // 浮层跟随卡片：容器滚动时重新定位（capture 才能收到 .main 的滚动）
    document.addEventListener('scroll', function () {
      if (els.drawer.classList.contains('is-open') && drawerAnchor) placeDrawer(drawerAnchor);
    }, true);

    // 浮层不遮罩：点面板外任意位置关闭；点卡片则交给卡片自己切换
    document.addEventListener('click', function (e) {
      if (!els.drawer.classList.contains('is-open')) return;
      // 目标在事件处理过程中被重绘掉了（切帧、改标签等），不是"点外部"
      if (!e.target.isConnected) return;
      if (e.target.closest('#drawer') || e.target.closest('[data-id]')) return;
      closeDrawer();
    });

    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') {
        if (!els.cond.color.pop.hidden || !els.cond.collection.pop.hidden || !els.cond.status.pop.hidden || !els.colPop.hidden || !els.sourceColPop.hidden) {
          closePops();
        } else if (els.settingsModal.classList.contains('is-open')) {
          window.AtlasSettings.close();
        } else if (els.collectionModal.classList.contains('is-open')) {
          closeCollections();
        } else if (els.uploadModal.classList.contains('is-open')) {
          closeUpload();
        } else if (!els.agentPanel.hidden) {
          closeAgent();
        } else if (els.drawer.classList.contains('is-open')) {
          closeDrawer();
        } else if (els.sourceModal.classList.contains('is-open')) {
          closeSourceList();
        } else if (els.sidebar.classList.contains('is-open')) {
          closeSidebar();
        }
        return;
      }
      var editing = e.target && e.target.closest && e.target.closest('input, textarea, select');
      if (els.drawer.classList.contains('is-open') && !editing) {
        if (e.key === 'ArrowLeft') { e.preventDefault(); stepDrawer(-1); return; }
        if (e.key === 'ArrowRight') { e.preventDefault(); stepDrawer(1); return; }
      }
      var tag = (e.target.tagName || '').toLowerCase();
      if (e.key === '/' && tag !== 'input' && tag !== 'textarea' && tag !== 'select') {
        e.preventDefault();
        els.search.focus();
        els.search.select();
      }
    });
  }

  /* ---------------- 启动 ---------------- */

  function applyUrlParams() {
    var p;
    try { p = new URLSearchParams(location.search); } catch (e) { return; }
    var color = p.get('color');
    if (color && D.PALETTES.indexOf(color) !== -1) state.color = color;
    var tag = p.get('tag');
    if (tag) {
      state.tags = tag.split(',').map(function (s) { return s.trim(); }).filter(Boolean);
    }
    var no = p.get('no');
    if (no) {
      var parts = no.split(',');
      state.noTag = { A: parts.indexOf('A') !== -1, D: parts.indexOf('D') !== -1 };
    }
    var col = p.get('collection');
    if (col && D.COLLECTIONS.some(function (c) { return c.name === col; })) state.collection = col;
    var scope = p.get('scope');
    if (['all', 'recent', 'favorite', 'trash', 'unfiled', 'untagged'].indexOf(scope) !== -1) state.scope = scope;
    var type = p.get('type');
    if (['all', 'image', 'article', 'doc', 'video'].indexOf(type) !== -1) state.type = type;
    var q = p.get('q');
    if (q) state.q = q;
    var smart = p.get('smart');
    if (smart) {
      var f = smartById(smart);
      if (f) {
        var sq = f.query || {};
        state.scope = sq.scope || 'all';
        state.type = sq.type || 'all';
        state.collection = sq.collection || null;
        state.tags = Array.isArray(sq.tags) ? sq.tags.slice() : (sq.tag ? [sq.tag] : []);
        state.noTag = { A: !!(sq.noTag && sq.noTag.A), D: !!(sq.noTag && sq.noTag.D) };
        state.color = sq.color || null;
        state.q = sq.q || '';
        state.sort = sq.sort || 'updated';
        state.sortDir = sq.dir || V.SORT_DEFAULT_DIR[state.sort] || 'desc';
        state.filters = { fav: !!(sq.filters && sq.filters.fav), status: (sq.filters && sq.filters.status) || null };
        state.smartId = smart;
      }
    }
  }

  function init() {
    try {
      var savedView = localStorage.getItem('atlas:view');
      if (savedView === 'grid' || savedView === 'auto' || savedView === 'list') state.view = savedView;
      var savedDensity = localStorage.getItem('atlas:density');
      if (savedDensity === 's' || savedDensity === 'm' || savedDensity === 'l') state.density = savedDensity;
      state.columns = loadColumns();
      var savedTheme = localStorage.getItem('atlas:theme');
      if (savedTheme === 'light' || savedTheme === 'dark') setTheme(savedTheme);
    } catch (e) {}

    applyUrlParams();
    els.search.value = state.q;

    els.drawer.inert = true;
    els.uploadModal.inert = true;
    els.drawerTitle.classList.add('editable');
    els.drawerTitle.title = '点击重命名';
    initStorage();
    bind();
    renderSkeletons();

    setTimeout(function () {
      render();
      seedAgent();
      var deep = null;
      try { deep = new URLSearchParams(location.search).get('id'); } catch (e) {}
      if (deep && S.byId(deep)) openDrawer(deep);
    }, 420);
  }

  // 数据在本地服务端：先拿到全量快照再初始化界面（store.js 负责启动失败时的说明页）。
  S.init().then(init).catch(function () {});
})();
