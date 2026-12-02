(function () {
  var S = window.AtlasStore;
  var D = window.AtlasData;
  var toastTimer = null;

  function esc(s) {
    return String(s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function parseDate(iso) {
    var p = String(iso).split('T');
    var d = p[0].split('-').map(Number);
    var t = (p[1] || '00:00:00').split(':').map(Number);
    return new Date(d[0], d[1] - 1, d[2], t[0] || 0, t[1] || 0, t[2] || 0);
  }

  function pad(n) {
    return (n < 10 ? '0' : '') + n;
  }

  function shiftDays(iso, days) {
    var d = parseDate(iso);
    d.setDate(d.getDate() + days);
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + 'T' + pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds());
  }

  function statusPill(a) {
    if (a.status === 'ready') return '<span class="status-pill ok"><span class="dot dot-ok"></span>已就绪</span>';
    if (a.status === 'processing') return '<span class="status-pill processing"><span class="dot dot-warn"></span>转码中</span>';
    if (a.status === 'index-only') return '<span class="status-pill index-only"><span class="dot dot-warn"></span>仅索引</span>';
    return '<span class="status-pill error"><span class="dot dot-danger"></span>预览失败</span>';
  }

  function versionList(a, opts) {
    opts = opts || {};
    var notes = opts.notes || ['当前版本 · 更新元数据与标签', '补充说明与关联素材', '首次上传'];
    var step = opts.step || 6;
    var n = parseInt(String(a.version || 'v1').replace(/[^0-9]/g, ''), 10) || 1;
    var out = [];
    for (var v = n; v >= Math.max(1, n - 2); v--) {
      var note = v === n ? notes[0] : v === n - 1 ? notes[1] : notes[2];
      var when = v === n ? a.updatedAt : shiftDays(a.updatedAt, -(n - v) * step);
      out.push({ v: 'v' + v, note: note, when: when });
    }
    return out;
  }

  function relatedAssets(a, opts) {
    opts = opts || {};
    var list = opts.list || S.assets();
    var collectionScore = opts.collectionScore == null ? 2 : opts.collectionScore;
    var typeScore = opts.typeScore == null ? 0 : opts.typeScore;
    var tagScore = opts.tagScore == null ? 2 : opts.tagScore;
    return list.filter(function (x) { return x.id !== a.id; })
      .map(function (x) {
        var score = x.collection === a.collection ? collectionScore : 0;
        if (x.type === a.type) score += typeScore;
        x.tags.forEach(function (t) { if (a.tags.indexOf(t) !== -1) score += tagScore; });
        return { a: x, score: score };
      })
      .sort(function (p, q) { return q.score - p.score; })
      .slice(0, 3)
      .map(function (o) { return o.a; });
  }

  // 排序 = 字段 + 方向（方向对所有字段通用）；字段值为空（如未回填的发布时间）永远垫底。
  var SORT_DEFAULT_DIR = {
    updated: 'desc', published: 'desc', created: 'desc', name: 'asc', size: 'desc', rating: 'desc',
    ext: 'asc', status: 'asc'
  };

  // 状态按「能用 → 不能用」排，不是按文案拼音：ready → 仅索引 → 转码中 → 预览失败。
  var STATUS_RANK = { ready: 0, 'index-only': 1, processing: 2, error: 3 };

  var SORT_GET = {
    updated: function (a) { return parseDate(a.updatedAt); },
    published: function (a) { return a.publishedAt ? parseDate(a.publishedAt) : null; },
    created: function (a) { return parseDate(a.createdAt); },
    name: function (a) { return a.title; },
    size: function (a) { return a.bytes; },
    rating: function (a) { return a.rating || 0; },
    ext: function (a) { return a.ext || null; },
    status: function (a) { return STATUS_RANK[a.status] == null ? STATUS_RANK.ready : STATUS_RANK[a.status]; }
  };

  function sortAssets(list, field, dir) {
    var get = SORT_GET[field] || SORT_GET.updated;
    var sign = dir === 'asc' ? 1 : -1;
    return list.slice().sort(function (a, b) {
      var va = get(a), vb = get(b);
      if (va == null || vb == null) return (va == null ? 1 : 0) - (vb == null ? 1 : 0);
      var c = typeof va === 'string' ? va.localeCompare(vb, 'zh-Hans-CN') : (va < vb ? -1 : va > vb ? 1 : 0);
      // 评分同分时保持旧的「最近更新在前」，其余字段同值维持原序。
      return c ? c * sign : (field === 'rating' ? parseDate(b.updatedAt) - parseDate(a.updatedAt) : 0);
    });
  }

  /** 卡片脚上的时间：有发布时间就显示它（绝对日期），没有回退「更新 X 天前」；两者都空给破折号。 */
  function cardWhen(a) {
    var iso = a.publishedAt;
    if (iso) return { text: iso.slice(0, 10), full: fullTime(iso) };
    if (a.updatedAt) return { text: '更新 ' + D.timeAgo(a.updatedAt), full: fullTime(a.updatedAt) };
    return { text: '—', full: '' };
  }

  function fullTime(iso) {
    return iso.length > 10 ? iso.slice(0, 10) + ' ' + iso.slice(11, 16) : iso;
  }

  /** 把 from 列挪到 to 列前面/后面（拖列头用的）；名称列固定，不在 cols 里。 */
  function moveColumn(cols, from, to, after) {
    if (from === to || cols.indexOf(from) === -1 || cols.indexOf(to) === -1) return cols.slice();
    var next = cols.filter(function (k) { return k !== from; });
    next.splice(after ? next.indexOf(to) + 1 : next.indexOf(to), 0, from);
    return next;
  }

  function toast(msg, kind) {
    var el = document.getElementById('toast');
    var live = document.getElementById('live');
    if (!el) return;
    el.innerHTML = '<span class="dot ' + (kind === 'error' ? 'dot-danger' : kind === 'star' ? 'dot-warn' : 'dot-ok') + '"></span><span>' + esc(msg) + '</span>';
    el.classList.add('is-open');
    if (live) live.textContent = msg;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.classList.remove('is-open'); }, 2600);
  }

  function legacyCopy(text) {
    var ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    var ok = false;
    try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
    document.body.removeChild(ta);
    return ok;
  }

  function copyText(text) {
    var url = new URL(text, location.href).href;
    if (navigator.clipboard && navigator.clipboard.writeText) {
      return navigator.clipboard.writeText(url).then(function () { return true; }).catch(function () { return legacyCopy(url); });
    }
    return Promise.resolve(legacyCopy(url));
  }

  window.AtlasView = {
    esc: esc,
    parseDate: parseDate,
    pad: pad,
    shiftDays: shiftDays,
    statusPill: statusPill,
    versionList: versionList,
    relatedAssets: relatedAssets,
    SORT_DEFAULT_DIR: SORT_DEFAULT_DIR,
    SORT_GET: SORT_GET,
    sortAssets: sortAssets,
    cardWhen: cardWhen,
    moveColumn: moveColumn,
    toast: toast,
    copyText: copyText,
    legacyCopy: legacyCopy
  };
})();
