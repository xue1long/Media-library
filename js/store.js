// 前端唯一的数据访问层。元数据在本地服务端（server/），这里只做三件事：
// 启动时拉一次全量快照、把写操作转成 HTTP、失败时回滚并提示。
// 对上层（app.js / detail.js / ui.js）仍然暴露同步 API，所以调用点不用改。
(function () {
  var D = window.AtlasData;
  var assets = [];
  var trash = [];
  var index = Object.create(null);
  var trashSet = Object.create(null);
  var favCache = null;
  var countCache = null;
  // 打标池：集合 → 池文件 → 有序候选。服务端读 pools/，这里只缓存一次。
  var pools = { default: '', collections: {}, pools: {} };
  // 正文整理技能：集合 → 技能 id。服务端每次现读 skill/，这里的缓存只在设置保存后刷新。
  var skills = { skills: [], errors: [], collections: [] };

  function reindex() {
    index = Object.create(null);
    trashSet = Object.create(null);
    assets.forEach(function (a) { index[a.id] = a; });
    trash.forEach(function (a) { index[a.id] = a; trashSet[a.id] = true; });
    favCache = null;
    countCache = null;
  }

  function esc(s) {
    return String(s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function toast(msg, kind) {
    if (window.AtlasView && window.AtlasView.toast) return window.AtlasView.toast(msg, kind);
    var el = document.getElementById('toast');
    if (!el) return;
    el.innerHTML = '<span class="dot ' + (kind === 'error' ? 'dot-danger' : 'dot-ok') + '"></span><span>' + esc(msg) + '</span>';
    el.classList.add('is-open');
    setTimeout(function () { el.classList.remove('is-open'); }, 2600);
  }

  function request(method, url, body) {
    var opts = { method: method, headers: {} };
    if (body !== undefined) {
      opts.headers['Content-Type'] = 'application/json';
      opts.body = JSON.stringify(body);
    }
    return fetch(url, opts).then(function (res) {
      return res.json().catch(function () { return {}; }).then(function (data) {
        if (!res.ok) throw new Error((data && data.error) || ('HTTP ' + res.status));
        return data;
      });
    });
  }

  function renderBootError(err) {
    if (document.getElementById('bootError')) return;
    var wrap = document.createElement('div');
    wrap.id = 'bootError';
    wrap.setAttribute('role', 'alert');
    wrap.style.cssText = 'position:fixed;inset:0;z-index:9999;display:grid;place-items:center;padding:24px;text-align:center;background:#0e1116;color:#e8edf4;font:14px/1.7 system-ui,"Segoe UI",sans-serif';
    wrap.innerHTML =
      '<div style="max-width:520px">' +
      '<h1 style="font-size:18px;margin:0 0 12px">本地服务未启动</h1>' +
      '<p style="margin:0 0 10px;color:#9aa7b8">素材库的元数据在本地服务里，不在浏览器里。请在项目目录运行：</p>' +
      '<code style="display:inline-block;background:#1b2230;padding:8px 14px;border-radius:8px">npm start</code>' +
      '<p style="margin:12px 0 0;color:#9aa7b8">然后访问 <b>http://127.0.0.1:7788</b>，不要用 file:// 直接打开。</p>' +
      '<p style="margin:14px 0 0;font-size:12px;color:#6b7889">' + esc(err && err.message || err) + '</p>' +
      '<button type="button" style="margin-top:16px;background:#2b6cff;color:#fff;border:0;border-radius:8px;padding:8px 16px;font:inherit;cursor:pointer" onclick="location.reload()">重试</button>' +
      '</div>';
    document.body.appendChild(wrap);
  }

  var DOT_CYCLE = ['dot-warn', 'dot-steel', 'dot-ok', 'dot-danger', 'dot-sand', 'dot-ink'];

  function applyCollections(list) {
    var known = {};
    (D.COLLECTIONS || []).forEach(function (c) { known[c.name] = c.dot; });
    D.COLLECTIONS = (list || []).map(function (c, i) {
      return { name: c.name, dot: known[c.name] || DOT_CYCLE[i % DOT_CYCLE.length] };
    });
  }

  function applyBootstrap(data) {
    assets = data.assets || [];
    trash = data.trash || [];
    reindex();
    applyCollections(data.collections);
    AtlasStore.stats = data.stats || null;
    AtlasStore.lastScanAt = data.lastScanAt || null;
  }

  /** 写失败后的兜底：以服务端为准整份重拉，而不是让界面停在假状态。 */
  function resync() {
    return request('GET', '/api/bootstrap').then(applyBootstrap).catch(function () {
      toast('与本地服务的连接已断开，刷新页面重试', 'error');
    });
  }

  function patch(id, localPatch, humanPatch) {
    var a = index[id];
    if (!a) return false;
    var prev = {};
    Object.keys(localPatch).forEach(function (k) { prev[k] = a[k]; a[k] = localPatch[k]; });
    countCache = null;
    request('PATCH', '/api/assets/' + encodeURIComponent(id), humanPatch || localPatch).catch(function (err) {
      Object.keys(prev).forEach(function (k) { a[k] = prev[k]; });
      toast('保存失败：' + err.message, 'error');
      resync();
    });
    return true;
  }

  var AtlasStore = {
    stats: null,
    lastScanAt: null,

    init: function () {
      var url = '/api/bootstrap';
      return Promise.all([
        fetch(url, { headers: { Accept: 'application/json' } }).then(function (res) {
          if (!res.ok) throw new Error('HTTP ' + res.status);
          return res.json();
        }),
        // 池拿不到不算启动失败：面板退回全库频次，写入仍由服务端兜底。
        fetch('/api/pools').then(function (res) { return res.ok ? res.json() : null; }).catch(function () { return null; }),
        // 技能同理：拿不到就是「没有技能」，面板只剩基础规则。
        fetch('/api/skills').then(function (res) { return res.ok ? res.json() : null; }).catch(function () { return null; })
      ]).then(function (pair) {
        if (pair[1]) pools = pair[1];
        if (pair[2]) skills = pair[2];
        applyBootstrap(pair[0]);
        return pair[0];
      }).catch(function (err) {
        renderBootError(err);
        throw err;
      });
    },

    assets: function () { return assets; },
    trash: function () { return trash; },
    byId: function (id) { return index[id] || null; },
    isTrash: function (id) { return !!trashSet[id]; },

    pools: function () { return pools; },
    skills: function () { return skills; },
    /** 设置页保存绑定后重拉：面板下拉要能看到新绑定，不然得刷新整页。 */
    loadSkills: function () {
      return request('GET', '/api/skills').then(function (data) {
        skills = data || skills;
        return skills;
      }).catch(function () { return skills; });
    },
    /** 素材所属集合绑定的技能 id（kind: 'tidy' | 'decompose'）；'' = 没绑。 */
    skillFor: function (collection, kind) {
      var hit = (skills.collections || []).filter(function (c) { return c.name === collection; })[0];
      if (!hit) return '';
      return (kind === 'decompose' ? hit.decomposeSkill : hit.tidySkill) || '';
    },
    /** 集合当前池的有序标签；集合没登记池时落 default，再没有就空数组。 */
    poolTagsFor: function (collection) {
      var file = pools.collections[collection] || pools.default;
      var p = pools.pools[file];
      return p && Array.isArray(p.tags) ? p.tags : [];
    },

    addUpload: function (file, opts) {
      opts = opts || {};
      var q = '/api/assets?name=' + encodeURIComponent(file.name) +
        '&collection=' + encodeURIComponent(opts.collection || '');
      return fetch(q, {
        method: 'POST',
        headers: { 'Content-Type': 'application/octet-stream' },
        body: file
      }).then(function (res) {
        return res.json().catch(function () { return {}; }).then(function (data) {
          if (!res.ok) throw new Error((data && data.error) || 'HTTP ' + res.status);
          assets.unshift(data);
          reindex();
          return data;
        });
      });
    },

    moveToTrash: function (ids) {
      var moved = [];
      ids.forEach(function (id) {
        var i = assets.indexOf(index[id]);
        if (i === -1) return;
        var a = assets.splice(i, 1)[0];
        a.deletedAt = new Date().toISOString().slice(0, 19);
        trash.unshift(a);
        moved.push(a);
      });
      reindex();
      moved.forEach(function (a) {
        request('POST', '/api/assets/' + encodeURIComponent(a.id) + '/trash').catch(function (err) {
          toast('移入回收站失败：' + err.message, 'error');
          resync();
        });
      });
    },

    restore: function (ids) {
      var back = [];
      ids.forEach(function (id) {
        var i = trash.indexOf(index[id]);
        if (i === -1) return;
        var a = trash.splice(i, 1)[0];
        a.deletedAt = null;
        assets.unshift(a);
        back.push(a);
      });
      reindex();
      back.forEach(function (a) {
        request('POST', '/api/assets/' + encodeURIComponent(a.id) + '/restore').catch(function (err) {
          toast('恢复失败：' + err.message, 'error');
          resync();
        });
      });
    },

    removePermanently: function (ids) {
      ids.forEach(function (id) {
        var a = index[id];
        if (!a) return;
        var i = trash.indexOf(a);
        if (i !== -1) trash.splice(i, 1);
        request('DELETE', '/api/assets/' + encodeURIComponent(id)).catch(function (err) {
          toast('彻底删除失败：' + err.message, 'error');
          resync();
        });
      });
      reindex();
    },

    setTags: function (id, tags) {
      return patch(id, { tags: tags.slice() }, { tags: tags.slice() });
    },

    /** 评分 0–5，0 = 未评分。 */
    setRating: function (id, value) {
      var a = index[id];
      if (!a) return false;
      var n = Math.max(0, Math.min(5, Math.round(Number(value) || 0)));
      return patch(id, { rating: n }, { rating: n });
    },

    /** 正文整理：服务端拿默认 LLM 提供商调用，整理版写回 bodyClean。
     *  skill 一定显式传（''=基础规则），这样面板里选的那次覆盖才不会被集合绑定吃掉。 */
    tidyBody: function (id, skill) {
      return fetch('/api/assets/' + encodeURIComponent(id) + '/tidy', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ skill: skill || '' })
      })
        .then(function (res) {
          return res.json().catch(function () { return {}; }).then(function (data) {
            if (!res.ok) throw new Error((data && data.error) || ('HTTP ' + res.status));
            var a = index[id];
            if (a) a.bodyClean = data.bodyClean;
            return data;
          });
        });
    },

    /** 提示词拆解：框架来自集合绑定的拆解技能，结果写 promptDecomposed。 */
    decomposePrompt: function (id) {
      return fetch('/api/assets/' + encodeURIComponent(id) + '/decompose', { method: 'POST' })
        .then(function (res) {
          return res.json().catch(function () { return {}; }).then(function (data) {
            if (!res.ok) throw new Error((data && data.error) || ('HTTP ' + res.status));
            var a = index[id];
            if (a) a.promptDecomposed = data.promptDecomposed;
            return data;
          });
        });
    },

    addTag: function (id, tag) {
      var a = index[id];
      if (!a || !tag || a.tags.indexOf(tag) !== -1) return false;
      // 现场新建的标签服务端会写回池文件；本地先补上，面板不用等下一次加载。
      var file = pools.collections[a.collection] || pools.default;
      var p = pools.pools[file];
      if (p && Array.isArray(p.tags) && p.tags.indexOf(tag) === -1) p.tags.push(tag);
      return AtlasStore.setTags(id, a.tags.concat([tag]));
    },

    removeTag: function (id, tag) {
      var a = index[id];
      if (!a) return false;
      return AtlasStore.setTags(id, a.tags.filter(function (t) { return t !== tag; }));
    },

    update: function (id, humanPatch) {
      return patch(id, humanPatch, humanPatch);
    },

    toggleFavorite: function (id) {
      var a = index[id];
      if (!a) return false;
      a.favorite = !a.favorite;
      favCache = null;
      request('PATCH', '/api/assets/' + encodeURIComponent(id), { favorite: a.favorite }).catch(function (err) {
        a.favorite = !a.favorite;
        favCache = null;
        toast('收藏失败：' + err.message, 'error');
      });
      return a.favorite;
    },

    /** 批量写同一个值（评分 / 收藏）：一次请求，服务端逐条落 metadata.json。
       先改本地、失败的那几条回滚并回报条数——批量动作的价值是点完就走。 */
    setMany: function (ids, humanPatch) {
      var fields = Object.keys(humanPatch);
      var prev = [];
      ids.forEach(function (id) {
        var a = index[id];
        if (!a) return;
        var saved = {};
        fields.forEach(function (k) { saved[k] = a[k]; });
        prev.push({ a: a, saved: saved });
        fields.forEach(function (k) { a[k] = humanPatch[k]; });
      });
      favCache = null;
      var body = { ids: ids };
      fields.forEach(function (k) { body[k] = humanPatch[k]; });
      var rollback = function (list) {
        list.forEach(function (p) { fields.forEach(function (k) { p.a[k] = p.saved[k]; }); });
        favCache = null;
      };
      return request('POST', '/api/assets/bulk', body).then(function (data) {
        var failed = (data && data.failed) || [];
        if (failed.length) rollback(prev.filter(function (p) { return failed.indexOf(p.a.id) !== -1; }));
        return data;
      }, function (err) {
        rollback(prev);
        throw err;
      });
    },

    getFavorites: function () {
      if (!favCache) {
        favCache = Object.create(null);
        assets.forEach(function (a) { if (a.favorite) favCache[a.id] = true; });
        trash.forEach(function (a) { if (a.favorite) favCache[a.id] = true; });
      }
      return favCache;
    },

    isFavorite: function (id) { return !!AtlasStore.getFavorites()[id]; },

    collectionCount: function (name) {
      if (!countCache) {
        countCache = Object.create(null);
        assets.forEach(function (a) {
          if (a.collection) countCache[a.collection] = (countCache[a.collection] || 0) + 1;
        });
      }
      return countCache[name] || 0;
    },

    totalBytes: function (includeTrash) {
      var list = includeTrash ? assets.concat(trash) : assets;
      return list.reduce(function (sum, a) { return sum + (Number(a.bytes) || 0); }, 0);
    },

    resync: resync,

    /** 取单条完整详情（含提示词）并合并进内存快照；列表载荷里没有 prompt。 */
    detail: function (id) {
      return request('GET', '/api/assets/' + encodeURIComponent(id)).then(function (full) {
        var a = index[id];
        if (a && full) Object.keys(full).forEach(function (k) { a[k] = full[k]; });
        return full;
      });
    },

    /* ---------------- 集合（新建 / 重命名 / 排序 / 删除） ---------------- */

    createCollection: function (name) {
      return request('POST', '/api/collections', { name: name }).then(function (result) {
        var list = D.COLLECTIONS || [];
        D.COLLECTIONS = list.concat([{ name: result.name, dot: DOT_CYCLE[list.length % DOT_CYCLE.length] }]);
        return result;
      });
    },

    renameCollection: function (oldName, newName) {
      return request('PATCH', '/api/collections/' + encodeURIComponent(oldName), { name: newName }).then(function (result) {
        (D.COLLECTIONS || []).forEach(function (c) { if (c.name === oldName) c.name = result.name; });
        assets.concat(trash).forEach(function (a) { if (a.collection === oldName) a.collection = result.name; });
        countCache = null;
        // 绑定跟着集合名走：不刷新就会在面板里退回「基础规则」并把它当显式选择发出去。
        AtlasStore.loadSkills();
        return result;
      });
    },

    deleteCollection: function (name) {
      return request('DELETE', '/api/collections/' + encodeURIComponent(name)).then(function (result) {
        D.COLLECTIONS = (D.COLLECTIONS || []).filter(function (c) { return c.name !== name; });
        assets.concat(trash).forEach(function (a) { if (a.collection === name) a.collection = ''; });
        countCache = null;
        return result;
      });
    },

    reorderCollections: function (names) {
      var known = Object.create(null);
      (D.COLLECTIONS || []).forEach(function (c) { known[c.name] = c; });
      D.COLLECTIONS = names.map(function (n) { return known[n]; }).filter(Boolean);
      return request('POST', '/api/collections/reorder', { names: names }).catch(function (err) {
        toast('顺序没保存成功：' + err.message, 'error');
        resync();
        throw err;
      });
    }
  };

  window.AtlasStore = AtlasStore;
})();
