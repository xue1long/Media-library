// 标签就地编辑：点标签 chip → 弹出「同层级」候选 → 选中即保存。
// 层级来自池：P 平台只读 / A 内容域单选 / A2 子主题自动补父（视频转录的三层）；
// 其余轴（D 形态、S 风格、B 主体、T 题材、U 用途、M 模型、J 等）与无轴平铺池一样是普通多选切换。
(function () {
  var TL = window.AtlasTagLayers;
  var AXIS_LABEL = {
    P: '平台', A: '内容域', A2: '子主题', D: '内容形态',
    S: '风格', B: '主体', T: '题材', U: '用途', M: '模型', J: '其他'
  };

  function store() { return window.AtlasStore; }

  function poolFor(collection) {
    var P = store().pools();
    var file = P.collections[collection] || P.default;
    return file && P.pools && P.pools[file] ? P.pools[file] : null;
  }

  function axisOf(pool, tag) { return TL.axisOf(pool, tag); }
  function parentOf(pool, tag) { return TL.parentOf(pool, tag); }
  function uniq(list) { return list.filter(function (t, i) { return list.indexOf(t) === i; }); }

  /** 该素材当前所属域（池里 A 轴的那一个）。 */
  function domainOf(pool, tags) {
    return tags.find(function (t) { return axisOf(pool, t) === 'A'; }) || '';
  }

  /** 点击某个候选后的标签数组；平台只读，返回原数组。 */
  function nextTags(pool, current, axis, tag) {
    var tags = uniq(current.slice());
    if (axis === 'P' || !tag) return tags;
    var has = tags.indexOf(tag) !== -1;
    var dom = domainOf(pool, tags);

    if (axis === 'A') {
      if (has) return tags; // 域单选：点已选中的域不取消
      tags = tags.filter(function (t) {
        var ax = axisOf(pool, t);
        return ax !== 'A' && ax !== 'A2';
      });
      tags.push(tag);
    } else if (axis === 'A2') {
      if (has) {
        tags = tags.filter(function (t) { return t !== tag; });
      } else {
        var parent = parentOf(pool, tag);
        if (!dom || dom !== parent) {
          // 换了域：清掉旧域与其子主题，补上新域
          tags = tags.filter(function (t) {
            var ax = axisOf(pool, t);
            return ax !== 'A' && ax !== 'A2';
          });
          if (parent) tags.push(parent);
        }
        tags.push(tag);
      }
    } else {
      // 其余轴都是普通多选切换。早先只写了 D，多轴池（S/B/T、S/B/U/M/J）点标签会静默无操作。
      if (has) tags = tags.filter(function (t) { return t !== tag; });
      else tags.push(tag);
    }

    // 单条素材上限 5：超了先丢子主题，再丢形态（平台/域不动）
    while (tags.length > 5) {
      var drop = -1;
      for (var i = tags.length - 1; i >= 0; i--) {
        if (axisOf(pool, tags[i]) === 'A2') { drop = i; break; }
      }
      if (drop < 0) {
        for (var j = tags.length - 1; j >= 0; j--) {
          if (axisOf(pool, tags[j]) === 'D') { drop = j; break; }
        }
      }
      if (drop < 0) break;
      tags.splice(drop, 1);
    }
    return tags;
  }

  /** 当前层级可选的其他标签（平台只读，返回空）。 */
  function candidates(pool, current, axis) {
    if (!pool || axis === 'P') return [];
    var dom = domainOf(pool, current);
    var out = pool.tags.filter(function (t) { return axisOf(pool, t) === axis; });
    if (axis === 'A2') out = out.filter(function (t) { return dom && parentOf(pool, t) === dom; });
    return out;
  }

  var pop = null;

  function close() {
    if (!pop) return;
    pop.overlay.remove();
    pop = null;
  }

  function save(asset, tags, done) {
    // store 内部乐观更新 + 失败回滚；服务端会做池校验与别名归一。
    store().setTags(asset.id, tags);
    close();
    if (done) done();
  }

  function open(anchor, asset, axis, done) {
    close();
    var pool = poolFor(asset.collection);
    if (!pool) return;

    var list;
    if (axis) list = candidates(pool, asset.tags, axis);
    else {
      list = pool.tags.filter(function (t) {
        var ax = axisOf(pool, t);
        return ax === 'A' || ax === 'A2' || ax === 'D';
      });
      if (!TL.axisSets(pool).A.size) list = pool.tags.slice(); // 平铺池：全部可选（平台也可换）
    }

    var overlay = document.createElement('div');
    overlay.className = 'tag-pop-overlay';
    var panel = document.createElement('div');
    panel.className = 'tag-pop';
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-label', (axis ? (AXIS_LABEL[axis] || '标签') : '编辑标签') + '候选');

    var title = axis === 'P' ? '平台由来源决定，不可改' : '选择' + (AXIS_LABEL[axis] || '标签');
    if (!axis) title = '选择标签';
    var html = '<p class="tag-pop-title">' + title + '</p>';

    if (axis === 'P') {
      html += '<p class="tag-pop-note">平台从素材来源自动派生。</p>';
    } else {
      if (axis === 'A2') {
        var dom = domainOf(pool, asset.tags);
        if (!dom) html += '<p class="tag-pop-note">先给素材选一个内容域</p>';
      }
      if (!axis || list.length) {
        html += '<div class="tag-pop-list">' + list.map(function (t) {
          var on = asset.tags.indexOf(t) !== -1;
          var ax = axisOf(pool, t);
          var dis = (ax === 'A2' && axis !== 'A2' && !domainOf(pool, asset.tags)) ? ' disabled' : '';
          return '<button type="button" class="tag-pop-item' + (on ? ' is-on' : '') + '" data-pick="' + esc(t) +
            '" data-axis="' + esc(ax) + '" aria-pressed="' + on + '"' + dis + '>' + esc(t) + '</button>';
        }).join('') + '</div>';
      }
    }

    if (axis !== 'P') {
      html += '<div class="tag-pop-new"><input type="text" maxlength="12" placeholder="新建标签（回车添加）" aria-label="新建标签"><button type="button" data-new-go>添加</button></div>';
    }
    panel.innerHTML = html;
    overlay.appendChild(panel);
    document.body.appendChild(overlay);

    // 定位在 chip 附近，超出视口就翻转
    var r = anchor.getBoundingClientRect();
    panel.style.visibility = 'hidden';
    var pr = panel.getBoundingClientRect();
    var left = Math.min(Math.max(8, r.left), window.innerWidth - pr.width - 8);
    var top = r.bottom + 6;
    if (top + pr.height > window.innerHeight - 8) top = Math.max(8, r.top - pr.height - 6);
    panel.style.left = left + 'px';
    panel.style.top = top + 'px';
    panel.style.visibility = '';

    pop = { overlay: overlay };

    overlay.addEventListener('click', function (e) {
      if (e.target === overlay) { close(); return; }
      var pick = e.target.closest('[data-pick]');
      if (pick) {
        var tag = pick.getAttribute('data-pick');
        var ax = pick.getAttribute('data-axis') || axis;
        if (ax === 'P' && axis !== 'P') return;
        var before = asset.tags.slice();
        var next = nextTags(pool, asset.tags, ax, tag);
        if (next.join('|') === before.join('|')) { close(); if (done) done(); return; }
        asset.tags = next; // 让 follow-up 的 UI 立刻反映
        save(asset, next, done);
        return;
      }
      if (e.target.closest('[data-new-go]')) {
        var input = panel.querySelector('input');
        var value = input && String(input.value || '').trim();
        if (!value) return;
        var tagsNext = uniq(asset.tags.concat([value]));
        asset.tags = tagsNext;
        save(asset, tagsNext, done);
      }
    });
    panel.querySelector('input').addEventListener('keydown', function (e) {
      if (e.key === 'Enter') {
        e.preventDefault();
        var value = String(e.target.value || '').trim();
        if (!value) return;
        var tagsNext = uniq(asset.tags.concat([value]));
        asset.tags = tagsNext;
        save(asset, tagsNext, done);
      }
      if (e.key === 'Escape') { e.stopPropagation(); close(); }
    });
    panel.querySelector('input').focus();
  }

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && pop) { e.stopPropagation(); close(); }
  });

  window.AtlasTagEdit = {
    open: open,
    close: close,
    nextTags: nextTags,
    candidates: candidates,
    domainOf: domainOf,
    axisOfTag: function (asset, tag) {
      var p = poolFor(asset.collection);
      return p ? axisOf(p, tag) : '';
    }
  };
})();
