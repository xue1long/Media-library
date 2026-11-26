(function () {
  var D = window.AtlasData;
  var T = window.AtlasThumb;
  var S = window.AtlasStore;
  var V = window.AtlasView;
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

  var STATUS_LABEL = { ready: '已就绪', processing: '转码中', error: '预览失败' };
  var VIEW_LABEL = { grid: '卡片视图', auto: '自适应视图', list: '列表视图' };
  var SORT_LABEL = { updated: '最近更新', created: '最早创建', name: '名称 A–Z', size: '文件大小' };
  var SMART_KEY = 'atlas:smart:v1';

  var state = {
    scope: 'all',
    type: 'all',
    collection: null,
    tag: null,
    color: null,
    q: '',
    sort: 'updated',
    view: 'grid',
    density: 'm',
    filters: { fav: false, status: null },
    selected: {},
    selectMode: false,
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
    pageTitle: $('#pageTitle'),
    crumb: $('#crumbCurrent'),
    assetCount: $('#assetCount'),
    shotCount: $('#shotCount'),
    lastUpdated: $('#lastUpdated'),
    tabs: $$('.tab'),
    search: $('#searchInput'),
    sort: $('#sortSelect'),
    viewGrid: $('#viewGrid'),
    viewAuto: $('#viewAuto'),
    viewList: $('#viewList'),
    densityBtns: $$('[data-density]'),
    rail: $('#filterRail'),
    favFilter: $('#favFilter'),
    activeFilters: $('#activeFilters'),
    saveSmart: $('#saveSmart'),
    smartPop: $('#smartPop'),
    smartName: $('#smartName'),
    smartSave: $('#smartSave'),
    smartCancel: $('#smartCancel'),
    smartList: $('#smartList'),
    smartEmpty: $('#smartEmpty'),
    sideCollections: $('#sideCollections'),
    manageCollections: $('#manageCollections'),
    collectionModal: $('#collectionModal'),
    collectionList: $('#collectionList'),
    collectionCreate: $('#collectionCreate'),
    newCollectionName: $('#newCollectionName'),
    collectionClose: $('#collectionClose'),
    cond: {
      color: { btn: $('#condColorBtn'), pop: $('#condColor') },
      tag: { btn: $('#condTagBtn'), pop: $('#condTag') },
      collection: { btn: $('#condCollectionBtn'), pop: $('#condCollection') },
      status: { btn: $('#condStatusBtn'), pop: $('#condStatus') }
    },
    selectionBar: $('#selectionBar'),
    selCount: $('#selCount'),
    selectModeBtn: $('#selectModeBtn'),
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
      if (s.tag && a.tags.indexOf(s.tag) === -1) return false;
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
      tag: state.tag,
      color: state.color,
      q: state.q,
      filters: state.filters
    };
    if (patch) {
      if ('collection' in patch) s.collection = patch.collection;
      if ('tag' in patch) s.tag = patch.tag;
      if ('color' in patch) s.color = patch.color;
      if (patch.filters) s.filters = { fav: 'fav' in patch.filters ? patch.filters.fav : state.filters.fav, status: 'status' in patch.filters ? patch.filters.status : state.filters.status };
    }
    return sourceList().filter(function (a) {
      if (state.type !== 'all' && a.type !== state.type) return false;
      return matches(a, s, favs);
    }).length;
  }

  function scopeTitle() {
    if (state.smartId) {
      var f = smartById(state.smartId);
      if (f) return f.name;
    }
    if (state.collection) return state.collection;
    if (state.tag) return '标签 · ' + state.tag;
    if (state.color) return '色系 · ' + D.colorLabel(state.color);
    if (state.scope === 'recent') return '最近使用';
    if (state.scope === 'favorite') return '收藏';
    if (state.scope === 'trash') return '回收站';
    if (state.scope === 'unfiled') return '未分类';
    if (state.scope === 'untagged') return '未打标签';
    return '素材库';
  }

  function sortList(list) {
    var out = list.slice();
    if (state.sort === 'updated') out.sort(function (a, b) { return parseDate(b.updatedAt) - parseDate(a.updatedAt); });
    else if (state.sort === 'created') out.sort(function (a, b) { return parseDate(a.createdAt) - parseDate(b.createdAt); });
    else if (state.sort === 'name') out.sort(function (a, b) { return a.title.localeCompare(b.title, 'zh-Hans-CN'); });
    else if (state.sort === 'size') out.sort(function (a, b) { return b.bytes - a.bytes; });
    return out;
  }

  function typeMeta(a) {
    if (a.type === 'video') return (a.duration || '—') + ' · ' + a.ext;
    if (a.type === 'doc') return a.ext + ' · ' + a.pages + ' 页';
    if (a.type === 'article') return a.ext + ' · ' + a.pages + ' 屏';
    return a.dims;
  }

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
      tag: q.tag || null,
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
      tag: state.tag,
      color: state.color,
      q: state.q,
      sort: state.sort,
      filters: { fav: !!state.filters.fav, status: state.filters.status || null }
    };
  }

  function queryDirty() {
    return !!(state.type !== 'all' || state.collection || state.tag || state.color || state.q ||
      state.filters.fav || state.filters.status);
  }

  function autoSmartName() {
    var parts = [];
    if (state.collection) parts.push(state.collection);
    if (state.tag) parts.push('#' + state.tag);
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
    state.tag = q.tag || null;
    state.color = q.color || null;
    state.q = q.q || '';
    state.sort = q.sort || 'updated';
    state.filters = { fav: !!(q.filters && q.filters.fav), status: (q.filters && q.filters.status) || null };
    state.smartId = folder.id;
    els.search.value = state.q;
    closePops();
    render();
  }

  function renderSmart() {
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
    els.pageTitle.textContent = title;
    els.crumb.textContent = title + (state.type !== 'all' ? ' / ' + typeLabel(state.type) : '');
    document.title = 'Atlas · ' + title;

    var favs = favMap();
    var allList = S.assets();
    var counts = { all: allList.length, unfiled: 0, untagged: 0, recent: 0, favorite: 0, trash: S.trash().length };
    var shots = 0;
    allList.forEach(function (a) {
      if (!a.collection) counts.unfiled++;
      if (!a.tags || !a.tags.length) counts.untagged++;
      if (isRecent(a)) counts.recent++;
      if (favs[a.id]) counts.favorite++;
      shots += D.frameCount(a);
    });
    if (els.shotCount) els.shotCount.textContent = shots;
    Object.keys(counts).forEach(function (k) {
      var el = $('[data-count="' + k + '"]');
      if (el) el.textContent = counts[k];
    });

    renderCollectionNav();

    $$('.side-link[data-scope]').forEach(function (btn) {
      var detached = state.collection || state.tag || state.color || state.smartId;
      btn.classList.toggle('is-active', !detached && btn.getAttribute('data-scope') === state.scope);
    });
    $$('[data-collection]').forEach(function (btn) {
      btn.classList.toggle('is-active', btn.getAttribute('data-collection') === state.collection && !state.smartId);
    });
    $$('[data-tag]').forEach(function (btn) {
      btn.classList.toggle('is-active', btn.getAttribute('data-tag') === state.tag && !state.smartId);
    });

    var typeCounts = { all: 0, image: 0, article: 0, doc: 0, video: 0 };
    base.forEach(function (a) { typeCounts.all++; typeCounts[a.type]++; });
    els.tabs.forEach(function (tab) {
      var t = tab.getAttribute('data-type');
      var num = tab.querySelector('.num');
      if (num) num.textContent = typeCounts[t];
      tab.setAttribute('aria-selected', t === state.type ? 'true' : 'false');
    });

    var latest = base.reduce(function (best, a) {
      return !best || parseDate(a.updatedAt) > parseDate(best.updatedAt) ? a : best;
    }, null);
    els.lastUpdated.textContent = latest ? D.timeAgo(latest.updatedAt) : '—';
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

  function renderActiveFilters() {
    var chips = [];
    if (state.collection) chips.push({ label: '集合 · ' + state.collection, clear: 'collection' });
    if (state.tag) chips.push({ label: '标签 · ' + state.tag, clear: 'tag' });
    if (state.color) chips.push({ label: '色系 · ' + D.colorLabel(state.color), clear: 'color' });
    if (state.filters.status) chips.push({ label: '状态 · ' + STATUS_LABEL[state.filters.status], clear: 'status' });
    if (state.filters.fav) chips.push({ label: '仅收藏', clear: 'fav' });
    if (state.q) chips.push({ label: '搜索 · ' + state.q, clear: 'q' });

    if (!chips.length) {
      els.activeFilters.hidden = true;
      els.activeFilters.innerHTML = '';
      return;
    }
    els.activeFilters.hidden = false;
    els.activeFilters.innerHTML = chips.map(function (c) {
      return '<span class="filter-tag">' + esc(c.label) +
        '<button type="button" data-clear="' + c.clear + '" aria-label="移除筛选 ' + esc(c.label) + '">' + ICON.close + '</button></span>';
    }).join('') + '<button class="btn btn-ghost btn-sm" type="button" data-clear="all">清除全部</button>';
  }

  function clearFilters(which) {
    if (which === 'all' || which === 'collection') state.collection = null;
    if (which === 'all' || which === 'tag') state.tag = null;
    if (which === 'all' || which === 'color') state.color = null;
    if (which === 'all' || which === 'status') state.filters.status = null;
    if (which === 'all' || which === 'fav') state.filters.fav = false;
    if (which === 'all' || which === 'q') { state.q = ''; els.search.value = ''; }
    if (which === 'all') { state.scope = 'all'; state.type = 'all'; }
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
    if (kind === 'color') return state.color;
    if (kind === 'tag') return state.tag;
    if (kind === 'collection') return state.collection;
    if (kind === 'status') return state.filters.status;
    return null;
  }

  function renderRail() {
    var labels = { color: '颜色', tag: '标签', collection: '集合', status: '状态' };
    ['color', 'tag', 'collection', 'status'].forEach(function (kind) {
      var c = els.cond[kind];
      var v = railValue(kind);
      var text = labels[kind];
      if (v) text += ' · ' + (kind === 'color' ? D.colorLabel(v) : kind === 'status' ? STATUS_LABEL[v] : v);
      c.btn.innerHTML = esc(text);
      c.btn.classList.toggle('is-set', !!v);
      c.btn.setAttribute('aria-expanded', c.pop.hidden ? 'false' : 'true');
    });

    els.favFilter.setAttribute('aria-pressed', state.filters.fav ? 'true' : 'false');
    els.favFilter.classList.toggle('is-set', !!state.filters.fav);
    els.saveSmart.disabled = !queryDirty();

    // 色系
    els.cond.color.pop.innerHTML = '<p class="pop-title">色系</p><div class="swatch-grid">' +
      D.PALETTES.map(function (k) {
        return '<button class="swatch" type="button" data-rail="color" data-value="' + k + '" aria-pressed="' + (state.color === k ? 'true' : 'false') +
          '" title="' + D.colorLabel(k) + ' · ' + countWith({ color: k }) + ' 项" style="--sw: var(--art-' + k + '-light)">' +
          '<span class="sr-only">' + D.colorLabel(k) + '</span></button>';
      }).join('') +
      '<button class="swatch swatch-all" type="button" data-rail="color" data-value="" aria-pressed="' + (state.color ? 'false' : 'true') + '">全部</button>' +
      '</div>';

    // 标签（按使用频次取前 14 个）
    var tagCounts = {};
    S.assets().forEach(function (a) {
      (a.tags || []).forEach(function (t) { tagCounts[t] = (tagCounts[t] || 0) + 1; });
    });
    var tags = Object.keys(tagCounts).sort(function (p, q) {
      return tagCounts[q] - tagCounts[p] || p.localeCompare(q, 'zh-Hans-CN');
    });
    els.cond.tag.pop.innerHTML = '<p class="pop-title">标签</p>' +
      optRow('tag', '', '全部标签', countWith({ tag: null }), !state.tag) +
      tags.slice(0, 14).map(function (t) {
        return optRow('tag', t, t, countWith({ tag: t }), state.tag === t);
      }).join('');

    // 集合
    els.cond.collection.pop.innerHTML = '<p class="pop-title">集合</p>' +
      optRow('collection', '', '全部集合', countWith({ collection: null }), !state.collection) +
      D.COLLECTIONS.map(function (c) {
        return optRow('collection', c.name, c.name, countWith({ collection: c.name }), state.collection === c.name, c.dot);
      }).join('');

    // 状态
    els.cond.status.pop.innerHTML = '<p class="pop-title">状态</p>' +
      optRow('status', '', '全部状态', countWith({ filters: { status: null } }), !state.filters.status) +
      ['ready', 'processing', 'error'].map(function (k) {
        return optRow('status', k, STATUS_LABEL[k], countWith({ filters: { status: k } }), state.filters.status === k,
          k === 'ready' ? 'dot-ok' : k === 'processing' ? 'dot-warn' : 'dot-danger');
      }).join('');
  }

  function closePops() {
    Object.keys(els.cond).forEach(function (k) {
      els.cond[k].pop.hidden = true;
      els.cond[k].btn.setAttribute('aria-expanded', 'false');
    });
    els.smartPop.hidden = true;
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

  function checkButton(asset) {
    var on = !!state.selected[asset.id];
    return '<button class="check" type="button" role="checkbox" aria-checked="' + on + '" data-check="' + asset.id + '" aria-label="选择 ' + esc(asset.title) + '">' + ICON.check + '</button>';
  }

  function renderGrid(list) {
    var html = '<div class="asset-grid">';
    list.forEach(function (a) {
      var sel = state.selected[a.id] ? ' is-selected' : '';
      html += '<article class="asset-card' + sel + '" data-id="' + a.id + '">' +
        '<button class="card-open" type="button" data-open="' + a.id + '" aria-label="查看 ' + esc(a.title) + ' 的详情"></button>' +
        T.media(a) + checkButton(a) +
        '<div class="card-body">' +
          '<h3 class="card-title">' + esc(a.title) + '</h3>' +
          '<div class="card-meta"><span>' + esc(typeMeta(a)) + '</span><span class="sep">·</span><span>' + esc(a.collection || '未分类') + '</span></div>' +
          '<div class="card-tags">' + a.tags.slice(0, 3).map(function (t) { return '<span class="tag">' + esc(t) + '</span>'; }).join('') + '</div>' +
          '<div class="card-foot"><span class="when">' + D.timeAgo(a.updatedAt) + ' · ' + a.uses + ' 次引用</span>' + favButton(a) + '</div>' +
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
        '<div class="mason-meta"><span class="dims">' + esc(typeMeta(a)) + '</span>' + favButton(a) + '</div>' +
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

  function renderList(list) {
    var html = '<div class="asset-list" role="table" aria-label="素材列表">' +
      '<div class="list-head" role="row">' +
        '<span></span><span></span><span role="columnheader">名称</span>' +
        '<span role="columnheader" class="col-type">类型</span>' +
        '<span role="columnheader" class="col-collection">集合</span>' +
        '<span role="columnheader" class="col-size">大小</span>' +
        '<span role="columnheader" class="col-updated">更新</span>' +
        '<span></span>' +
      '</div>';
    list.forEach(function (a) {
      var sel = state.selected[a.id] ? ' is-selected' : '';
      html += '<div class="list-row' + sel + '" data-id="' + a.id + '" role="row">' +
        '<button class="row-open" type="button" data-open="' + a.id + '" aria-label="查看 ' + esc(a.title) + ' 的详情"></button>' +
        checkButton(a) +
        T.media(a) +
        '<div class="list-name"><strong>' + esc(a.title) + '</strong><span>' + esc(a.tags.join(' · ')) + ' · ' + esc(a.author) +
          (D.frameCount(a) > 1 ? ' · ' + D.frameCount(a) + ' 张' : '') + '</span></div>' +
        '<span class="list-cell col-type">' + typeLabel(a.type) + '</span>' +
        '<span class="list-cell col-collection">' + esc(a.collection || '未分类') + '</span>' +
        '<span class="list-cell num col-size">' + D.formatBytes(a.bytes) + '</span>' +
        '<span class="list-cell num col-updated">' + D.timeAgo(a.updatedAt) + '</span>' +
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
    if (state.scope === 'untagged' && !state.tag && !state.color && !state.q) {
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
    var ids = Object.keys(state.selected).filter(function (id) { return state.selected[id]; });
    els.selectionBar.hidden = ids.length === 0;
    els.selCount.textContent = ids.length;
    els.results.classList.toggle('select-mode', state.selectMode || ids.length > 0);
    els.selectModeBtn.setAttribute('aria-pressed', state.selectMode ? 'true' : 'false');
    els.selectModeBtn.textContent = state.selectMode ? '退出选择' : '批量选择';
    var removeBtn = $('#selRemove');
    if (removeBtn) removeBtn.textContent = state.scope === 'trash' ? '彻底删除' : '移入回收站';
  }

  function render() {
    var base = baseList();
    updateChrome(base);
    renderActiveFilters();
    initStorage();

    var list = sortList(base.filter(function (a) { return state.type === 'all' || a.type === state.type; }));
    // 一次最多渲染 PAGE 张卡片：两万多条一次性插进 DOM 会直接把页面卡死。
    var sig = [state.scope, state.type, state.collection, state.tag, state.color, state.q, state.sort, state.smartId, state.view].join('|');
    if (sig !== state.limitSig) { state.limitSig = sig; state.limit = PAGE; }
    var shown = list.slice(0, state.limit);
    els.assetCount.textContent = list.length;
    els.results.setAttribute('data-density', state.density);
    els.results.setAttribute('data-view', state.view);
    els.rail.hidden = state.scope === 'trash';

    els.viewGrid.setAttribute('aria-pressed', state.view === 'grid' ? 'true' : 'false');
    els.viewAuto.setAttribute('aria-pressed', state.view === 'auto' ? 'true' : 'false');
    els.viewList.setAttribute('aria-pressed', state.view === 'list' ? 'true' : 'false');
    els.sort.value = state.sort;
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
          : '<span>按' + SORT_LABEL[state.sort] + '排序 · ' + VIEW_LABEL[state.view] + '</span>')
      : '<span>当前范围没有素材</span><span></span>';

    renderSelection();
    renderRail();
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

  function paintPreview(a) {
    var host = els.drawerBody.querySelector('.drawer-preview');
    if (!host) return;
    host.classList.toggle('is-tall', previewRatio(a) < 0.8);
    host.innerHTML = previewHTML(a);
    host.scrollTop = 0;
  }

  function drawerHTML(a) {
    var on = S.isFavorite(a.id);
    var inTrash = S.isTrash(a.id);
    var colorKey = D.colorOf(a);
    var tall = previewRatio(a) < 0.8;
    var html = '<div class="drawer-preview' + (tall ? ' is-tall' : '') + '">' + previewHTML(a) + '</div>' +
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
        '<dt>更新</dt><dd>' + D.fullDate(a.updatedAt) + '</dd>' +
        '<dt>上传者</dt><dd>' + esc(a.author) + '</dd>' +
        (a.credit ? '<dt>署名</dt><dd>' + esc(a.credit) + '</dd>' : '') +
        (a.license ? '<dt>授权</dt><dd>' + esc(a.license) + '</dd>' : '') +
        '<dt>来源</dt><dd class="editable" data-edit="source" role="button" tabindex="0" aria-label="修改来源">' + sourceHTML(a.source) + '</dd>' +
        '<dt>引用</dt><dd>' + a.uses + ' 次 · 最近 ' + D.timeAgo(a.lastUsed || a.updatedAt) + '</dd>' +
      '</dl></section>';

    html += '<section><div class="sec-title"><span>描述</span><span class="editable-hint">点击编辑</span></div>' +
      '<p class="note editable" data-edit="desc" role="button" tabindex="0" aria-label="编辑描述">' + (a.desc ? esc(a.desc) : '<span class="is-empty">补充一句说明，方便以后检索</span>') + '</p></section>';

    if (a.prompt) {
      html += '<section><div class="sec-title"><span>提示词</span>' +
        '<button class="btn btn-ghost btn-sm" type="button" data-action="copy-prompt">复制</button></div>' +
        '<pre class="prompt-block">' + esc(a.prompt) + '</pre></section>';
    }

    if (a.body) {
      html += '<section><div class="sec-title"><span>正文</span>' +
        '<button class="btn btn-ghost btn-sm" type="button" data-action="copy-body">复制</button></div>' +
        '<pre class="prompt-block body-block">' + esc(a.body) + '</pre></section>';
    }

    html += '<section><div class="sec-title"><span>标签</span><span>' + a.tags.length + ' 个</span></div><div class="tag-edit" id="tagEdit">' +
      a.tags.map(function (t) {
        return '<span class="tag">' + esc(t) + '<button type="button" data-remove-tag="' + esc(t) + '" aria-label="移除标签 ' + esc(t) + '">' + ICON.close + '</button></span>';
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
    state.openId = id;
    els.drawerTitle.textContent = a.title;
    els.drawerType.textContent = D.TYPE_META[a.type].en + ' · ' + a.id + ' · ' + a.version;
    els.drawerBody.innerHTML = drawerHTML(a);
    Array.prototype.forEach.call(
      els.drawerBody.querySelectorAll('.drawer-info, .drawer-preview'),
      function (el) { el.scrollTop = 0; }
    );

    var list = currentList();
    var idx = -1;
    for (var i = 0; i < list.length; i++) if (list[i].id === id) idx = i;
    els.drawerPrev.disabled = idx <= 0;
    els.drawerNext.disabled = idx === -1 || idx >= list.length - 1;
    if (els.drawer.classList.contains('is-open')) placeDrawer(drawerAnchor);
  }

  // 抽屉内的连续浏览：沿用当前筛选与排序，不离开上下文。
  function currentList() {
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
    if (next) openDrawer(next.id, document.querySelector('[data-id="' + next.id + '"]'));
  }

  // 宽面板定位：先试卡片右侧，再试左侧；两边都放不下就在视口内水平居中、与卡片顶部对齐。
  function placeDrawer(anchor) {
    var margin = 12;
    var vw = window.innerWidth;
    var vh = window.innerHeight;
    if (anchor && !anchor.isConnected && state.openId) anchor = document.querySelector('[data-id="' + state.openId + '"]');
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
    els.drawer.setAttribute('aria-hidden', 'true');
    els.drawer.inert = true;
    state.openId = null;
    drawerAnchor = null;
    if (lastFocus && document.contains(lastFocus)) lastFocus.focus();
  }

  /* ---------------- 内联编辑 ---------------- */

  function startDrawerEdit(node, field) {
    var a = findAsset(state.openId);
    if (!a || node.querySelector('input, textarea, select')) return;
    if (field === 'collection') return startCollectionPick(node, a);

    var multiline = field === 'desc';
    var input = document.createElement(multiline ? 'textarea' : 'input');
    input.className = 'inline-edit';
    input.value = a[field] || '';
    input.setAttribute('aria-label', field === 'title' ? '素材标题' : field === 'desc' ? '素材描述' : '素材来源');
    if (field === 'source') input.placeholder = '来源链接或说明，留空表示无来源';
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
        else patch.source = raw || null;
        if (S.update(a.id, patch)) {
          toast(field === 'source' && !raw ? '已清空来源' : '已保存');
          if (field === 'title' || field === 'desc') render();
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

  function addTag(id, value) {
    var tag = String(value || '').trim();
    if (!tag) return;
    var added = S.addTag(id, tag);
    renderDrawer(id);
    render();
    toast(added ? '已添加标签「' + tag + '」' : '标签「' + tag + '」已存在');
  }

  function removeTag(id, tag) {
    if (!S.removeTag(id, tag)) return;
    renderDrawer(id);
    render();
    toast('已移除标签「' + tag + '」');
  }

  function showTagInput() {
    var wrap = $('#tagEdit');
    if (!wrap || $('#tagInput')) return;
    var add = wrap.querySelector('[data-add-tag]');
    if (add) add.remove();
    var input = document.createElement('input');
    input.id = 'tagInput';
    input.className = 'tag-input';
    input.setAttribute('aria-label', '新标签名称');
    input.placeholder = '标签名';
    input.maxLength = 12;
    wrap.appendChild(input);
    input.focus();
    var done = false;
    function commit() {
      if (done) return;
      done = true;
      var v = input.value;
      if (v.trim()) addTag(state.openId, v);
      else renderDrawer(state.openId);
    }
    input.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); commit(); }
      if (e.key === 'Escape') { e.stopPropagation(); done = true; renderDrawer(state.openId); }
    });
    input.addEventListener('blur', commit);
  }

  /* ---------------- 集合管理（新建 / 重命名 / 排序 / 删除） ---------------- */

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
        '<button class="btn btn-ghost btn-sm" type="button" data-del="1">删除</button>' +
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
    var collection = state.collection || '';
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
      state.tag = null;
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

  function closeSidebar() {
    els.sidebar.classList.remove('is-open');
    els.sidebarScrim.classList.remove('is-open');
    els.navToggle.setAttribute('aria-expanded', 'false');
  }

  /* ---------------- 事件绑定 ---------------- */

  function bind() {
    els.results.addEventListener('click', function (e) {
      var check = e.target.closest('[data-check]');
      if (check) { toggleSelect(check.getAttribute('data-check')); return; }
      var fav = e.target.closest('[data-fav]');
      if (fav) { toggleFavorite(fav.getAttribute('data-fav')); return; }
      var open = e.target.closest('[data-open]');
      if (open) { openDrawer(open.getAttribute('data-open'), open.closest('[data-id]') || open); return; }
      var clear = e.target.closest('[data-clear]');
      if (clear) { clearFilters(clear.getAttribute('data-clear')); return; }
    });

    els.tabs.forEach(function (tab) {
      tab.addEventListener('click', function () {
        state.type = tab.getAttribute('data-type');
        state.smartId = null;
        render();
      });
      tab.addEventListener('keydown', function (e) {
        if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
        e.preventDefault();
        var i = els.tabs.indexOf(tab);
        var next = els.tabs[(i + (e.key === 'ArrowRight' ? 1 : els.tabs.length - 1)) % els.tabs.length];
        next.focus();
        next.click();
      });
    });

    $$('.side-link[data-scope]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        state.scope = btn.getAttribute('data-scope');
        state.collection = null;
        state.tag = null;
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
      state.tag = null;
      state.smartId = null;
      closeSidebar();
      render();
    });

    $$('[data-tag]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var t = btn.getAttribute('data-tag');
        state.tag = state.tag === t ? null : t;
        state.scope = 'all';
        state.collection = null;
        state.smartId = null;
        closeSidebar();
        render();
      });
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
      render();
    });

    els.viewGrid.addEventListener('click', function () { setView('grid'); });
    els.viewAuto.addEventListener('click', function () { setView('auto'); });
    els.viewList.addEventListener('click', function () { setView('list'); });

    els.densityBtns.forEach(function (b) {
      b.addEventListener('click', function () { setDensity(b.getAttribute('data-density')); });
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
        if (kind === 'color') state.color = state.color === value ? null : value;
        if (kind === 'tag') state.tag = state.tag === value ? null : value;
        if (kind === 'collection') state.collection = state.collection === value ? null : value;
        if (kind === 'status') state.filters.status = state.filters.status === value ? null : value;
        state.smartId = null;
        closePops();
        render();
      });
    });

    els.favFilter.addEventListener('click', function () {
      state.filters.fav = !state.filters.fav;
      state.smartId = null;
      render();
    });

    els.saveSmart.addEventListener('click', function (e) {
      e.stopPropagation();
      var open = els.smartPop.hidden;
      closePops();
      els.smartPop.hidden = !open;
      if (open) {
        els.smartName.value = '';
        els.smartName.placeholder = autoSmartName();
        els.smartName.focus();
      }
    });

    els.smartPop.addEventListener('click', function (e) { e.stopPropagation(); });

    function commitSmart() {
      var name = els.smartName.value.trim() || autoSmartName();
      var list = loadSmart();
      list.push({ id: 'sm-' + Date.now().toString(36), name: name, query: currentQuery() });
      saveSmartList(list);
      els.smartPop.hidden = true;
      toast('已保存智能文件夹「' + name + '」');
      render();
    }

    els.smartSave.addEventListener('click', commitSmart);
    els.smartName.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') { e.preventDefault(); commitSmart(); }
      if (e.key === 'Escape') { e.stopPropagation(); els.smartPop.hidden = true; }
    });
    els.smartCancel.addEventListener('click', function () { els.smartPop.hidden = true; });

    els.smartList.addEventListener('click', function (e) {
      var del = e.target.closest('[data-smart-del]');
      if (del) {
        var id = del.getAttribute('data-smart-del');
        saveSmartList(loadSmart().filter(function (f) { return f.id !== id; }));
        if (state.smartId === id) state.smartId = null;
        toast('已删除智能文件夹');
        render();
        return;
      }
      var btn = e.target.closest('[data-smart]');
      if (btn) {
        var folder = smartById(btn.getAttribute('data-smart'));
        if (folder) { closeSidebar(); applySmart(folder); }
      }
    });

    document.addEventListener('click', function (e) {
      if (!e.target.closest('.cond')) closePops();
    });

    els.activeFilters.addEventListener('click', function (e) {
      var b = e.target.closest('[data-clear]');
      if (b) clearFilters(b.getAttribute('data-clear'));
    });

    els.selectModeBtn.addEventListener('click', function () {
      state.selectMode = !state.selectMode;
      if (!state.selectMode) state.selected = {};
      render();
    });

    $('#selClear').addEventListener('click', function () {
      state.selected = {};
      state.selectMode = false;
      render();
    });

    $('#selFavorite').addEventListener('click', function () {
      var ids = selectedIds();
      var map = favMap();
      ids.forEach(function (id) { map[id] = true; });
      D.saveFavorites(map);
      toast('已收藏 ' + ids.length + ' 项素材', 'star');
      state.selected = {};
      state.selectMode = false;
      render();
    });

    $('#selDownload').addEventListener('click', function () {
      toast('已开始打包下载 ' + selectedIds().length + ' 项素材');
    });

    $('#selRemove').addEventListener('click', function () {
      var ids = selectedIds();
      if (!ids.length) return;
      if (state.scope === 'trash') {
        S.removePermanently(ids);
        toast('已彻底删除 ' + ids.length + ' 项素材');
      } else {
        S.moveToTrash(ids);
        toast('已移入回收站 ' + ids.length + ' 项素材');
      }
      if (state.openId && ids.indexOf(state.openId) !== -1) closeDrawer();
      state.selected = {};
      state.selectMode = false;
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
      var message = count
        ? '删除集合「' + name + '」？' + count + ' 项素材会回到未分类，素材本身不会被删除。'
        : '删除空集合「' + name + '」？';
      if (!window.confirm(message)) return;
      S.deleteCollection(name).then(function () {
        if (state.collection === name) state.collection = null;
        toast('已删除集合「' + name + '」');
        render();
        renderCollectionManager();
      }).catch(function (err) { toast(err.message, 'error'); });
    });
    $('#uploadClose').addEventListener('click', closeUpload);
    $('#uploadCancel').addEventListener('click', closeUpload);
    els.modalScrim.addEventListener('click', function () {
      if (els.collectionModal.classList.contains('is-open')) closeCollections();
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

    els.drawerBody.addEventListener('click', function (e) {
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
      if (e.target.closest('[data-add-tag]')) { showTagInput(); return; }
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
        if (!els.cond.color.pop.hidden || !els.cond.tag.pop.hidden || !els.cond.collection.pop.hidden || !els.cond.status.pop.hidden || !els.smartPop.hidden) {
          closePops();
        } else if (els.collectionModal.classList.contains('is-open')) {
          closeCollections();
        } else if (els.uploadModal.classList.contains('is-open')) {
          closeUpload();
        } else if (!els.agentPanel.hidden) {
          closeAgent();
        } else if (els.drawer.classList.contains('is-open')) {
          closeDrawer();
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
    if (tag) state.tag = tag;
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
        state.tag = sq.tag || null;
        state.color = sq.color || null;
        state.q = sq.q || '';
        state.sort = sq.sort || 'updated';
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
