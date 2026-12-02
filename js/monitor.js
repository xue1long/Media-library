// 来源监控页：盯一个 B站 UP 主空间、一个收藏夹（B站/小红书/抖音），或 Midjourney 探索榜，按间隔巡检、把新内容导进素材库。
// 只通过 /api/watch* 读写；定时器在服务端，页面关了也照跑。
(function () {
  var view = document.getElementById('monitorView');
  if (!view) return;
  var main = document.getElementById('main');
  var els = {
    form: document.getElementById('watchForm'),
    kind: document.getElementById('watchKind'),
    urlField: document.getElementById('watchUrlField'),
    url: document.getElementById('watchUrl'),
    albumField: document.getElementById('watchAlbumField'),
    album: document.getElementById('watchAlbum'),
    albumHint: document.getElementById('watchAlbumHint'),
    name: document.getElementById('watchName'),
    collection: document.getElementById('watchCollection'),
    interval: document.getElementById('watchInterval'),
    detailField: document.getElementById('watchDetailField'),
    detailLimit: document.getElementById('watchDetailLimit'),
    subtitlesField: document.getElementById('watchSubtitlesField'),
    subtitles: document.getElementById('watchSubtitles'),
    list: document.getElementById('watchList'),
    cookie: document.getElementById('watchCookie'),
    hint: document.getElementById('watchHint'),
    refresh: document.getElementById('watchRefresh'),
    sideCount: document.getElementById('watchSideCount'),
    tabs: document.querySelectorAll('[data-watch-tab]'),
    targetsPanel: document.getElementById('watchTargetsPanel'),
    uploadersPanel: document.getElementById('watchUploadersPanel'),
    uploaderList: document.getElementById('watchUploaderList'),
    uploaderSearch: document.getElementById('watchUploaderSearch'),
    uploaderCount: document.getElementById('watchUploaderCount'),
    uploaderHint: document.getElementById('watchUploaderHint'),
    note: document.getElementById('watchUploaderNote'),
    platforms: document.querySelectorAll('[data-uploader-platform]')
  };
  var state = {
    targets: [], albums: [], login: {}, pollTimer: null, armed: null,
    tab: 'targets', uploaderPlatform: 'bilibili', uploaders: {}, uploaderFilter: '', adding: {}
  };

  var STATUS_TEXT = {
    idle: '待运行', running: '运行中', ok: '成功', error: '失败', blocked: '被风控'
  };
  var PLATFORM_LABEL = { bilibili: 'B站', xiaohongshu: '小红书', douyin: '抖音', midjourney: 'Midjourney' };
  var KIND_LABEL = { space: 'UP 主', album: '收藏夹', board: '榜单' };
  // 榜单只有一个、只进一个集合（标签池按集合绑，见 ADR 0022）：页面上不让改。
  var BOARD_COLLECTION = 'MJ 社区样本';
  var BOARD_URL = 'https://www.midjourney.com/explore?tab=top';

  function esc(text) {
    return String(text == null ? '' : text).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function fmt(iso) {
    if (!iso) return '—';
    return String(iso).replace('T', ' ').slice(0, 16);
  }

  /** 卡片里的数字格用短格式（MM-DD HH:MM），240px 宽也放得下。 */
  function fmtShort(iso) {
    if (!iso) return '—';
    return String(iso).replace('T', ' ').slice(5, 16);
  }

  function api(path, options) {
    return fetch(path, Object.assign({ headers: { 'Content-Type': 'application/json' } }, options))
      .then(function (res) { return res.json().then(function (body) { return { ok: res.ok, body: body }; }); });
  }

  function hint(text, isError) {
    els.hint.textContent = text || '';
    els.hint.hidden = !text;
    els.hint.classList.toggle('is-error', !!isError);
  }

  function albumHint(text) {
    els.albumHint.textContent = text || '';
    els.albumHint.hidden = !text;
  }

  /** 表单里的「来源类型」是平台+容器的组合值：bilibili-space / xiaohongshu-album … */
  function kindOf() {
    var value = els.kind.value;
    var dash = value.indexOf('-');
    return { platform: value.slice(0, dash), kind: value.slice(dash + 1) };
  }

  function showField(label, visible) {
    if (label) label.hidden = !visible;
  }

  function renderCollections() {
    // 集合候选取自 bootstrap；不额外造一套来源。
    fetch('/api/bootstrap').then(function (r) { return r.json(); }).then(function (data) {
      var names = (data.collections || []).map(function (c) { return c.name; });
      if (!names.length) names = ['视频转录'];
      if (names.indexOf('视频转录') === -1) names.unshift('视频转录');
      if (names.indexOf(BOARD_COLLECTION) === -1) names.push(BOARD_COLLECTION);
      var want = kindOf().kind === 'board' ? BOARD_COLLECTION : '视频转录';
      els.collection.innerHTML = names.map(function (n) {
        return '<option value="' + esc(n) + '"' + (n === want ? ' selected' : '') + '>' + esc(n) + '</option>';
      }).join('');
    }).catch(function () {
      els.collection.innerHTML = '<option value="视频转录">视频转录</option>';
    });
  }

  function renderAlbums() {
    var picked = kindOf();
    var list = state.albums.filter(function (a) { return a.platform === picked.platform; });
    els.album.innerHTML = list.map(function (a) {
      return '<option value="' + esc(a.name) + '" data-platform="' + esc(a.platform) +
        '" data-collection="' + esc(a.collection) + '">' + esc(a.name) + '</option>';
    }).join('');
    if (!list.length) {
      albumHint('tools/favorites/albums.json 里还没有「' + (PLATFORM_LABEL[picked.platform] || picked.platform) +
        '」的收藏夹：加一条配置（平台 / 名字 / source），刷新这个页面就能选。');
    } else {
      albumHint('');
    }
  }

  /** 选中收藏夹时把集合跟着切到它在 albums.json 里配的那个（页面上仍可改）。 */
  function applyAlbumDefaults() {
    var option = els.album.selectedOptions && els.album.selectedOptions[0];
    if (!option) return;
    var want = option.getAttribute('data-collection');
    if (want && [].some.call(els.collection.options, function (o) { return o.value === want; })) {
      els.collection.value = want;
    }
  }

  function syncForm() {
    var picked = kindOf();
    var isAlbum = picked.kind === 'album';
    var isBoard = picked.kind === 'board';
    showField(els.urlField, !isAlbum && !isBoard);
    showField(els.albumField, isAlbum);
    showField(els.detailField, isAlbum);
    // 字幕只有 B站 有；抖音/小红书的正文来自列表或详情页，榜单没有正文。
    showField(els.subtitlesField, picked.platform === 'bilibili');
    if (isBoard) {
      els.collection.value = BOARD_COLLECTION;
      els.collection.disabled = true;
      els.interval.value = '24';
      albumHint('盯 Midjourney 官网探索榜（top）：每轮采集 → 打标 → 只导入「MJ 社区样本」，'
        + '已经在库的样本不会重复导入；不需要登录态。');
      return;
    }
    els.collection.disabled = false;
    if (isAlbum) renderAlbums(); else albumHint('');
  }

  function linkOf(t) {
    if (t.kind === 'board') {
      return '<a class="watch-link" href="' + BOARD_URL + '" target="_blank" rel="noreferrer">探索榜 top</a>';
    }
    if (t.kind === 'space') {
      return '<a class="watch-link" href="https://space.bilibili.com/' + esc(t.sourceId) +
        '/video" target="_blank" rel="noreferrer">mid ' + esc(t.sourceId) + '</a>';
    }
    if (t.platform === 'xiaohongshu') {
      return '<a class="watch-link" href="https://www.xiaohongshu.com/board/' + esc(t.sourceId) +
        '" target="_blank" rel="noreferrer">board ' + esc(t.sourceId) + '</a>';
    }
    return '<span class="watch-link">' + esc(t.sourceId) + '</span>';
  }

  /** 卡片上的数字格：值是主，标签是辅。 */
  function stat(value, label) {
    return '<div class="watch-stat"><dt>' + esc(label) + '</dt><dd>' + esc(value) + '</dd></div>';
  }

  function cardHtml(t) {
    var running = t.lastStatus === 'running';
    var stats = t.stats || { assets: 0, withBody: 0 };
    var progress = running && t.progress && t.progress.total
      ? Math.min(100, Math.round((t.progress.processed / t.progress.total) * 100))
      : 0;
    var platLabel = PLATFORM_LABEL[t.platform] || t.platform;
    return '' +
      '<article class="watch-card" data-id="' + t.id + '">' +
      '  <div class="watch-card-top">' +
      '    <div class="watch-head">' +
      '      <p class="watch-title" title="' + esc(t.name || t.sourceId) + '">' + esc(t.name || t.sourceId) + '</p>' +
      '      <p class="watch-meta">' + esc(platLabel) + ' · ' + esc(KIND_LABEL[t.kind] || t.kind) + ' · ' + esc(t.collection) +
      (t.platform === 'bilibili' ? ' · 字幕' + (t.subtitles ? '开' : '关') : '') + '</p>' +
      '    </div>' +
      '    <span class="watch-status is-' + esc(t.lastStatus) + '">' + esc(STATUS_TEXT[t.lastStatus] || t.lastStatus) + '</span>' +
      '  </div>' +
      '  <dl class="watch-stats">' +
      stat(stats.assets, '已入库') +
      (t.kind === 'board' ? stat(stats.withPrompt, '有提示词') : stat(stats.withBody, '有正文')) +
      stat(t.lastImported, '上次新增') +
      stat(t.intervalHours + 'h', '间隔') +
      stat(fmtShort(t.watermark), '最新条目') +
      stat(fmtShort(t.nextRunAt), '下次') +
      '  </dl>' +
      '  <p class="watch-meta">' + linkOf(t) + ' · 上次 ' + esc(fmt(t.lastRunAt)) + '</p>' +
      '  <div class="watch-bar' + (running ? ' is-running' : '') + '"><span style="width:' + progress + '%"></span></div>' +
      (running && t.progress ? '  <p class="watch-meta watch-progress">进度 ' + esc(t.progress.processed) + '/' + esc(t.progress.total) + '（已入库 ' + esc(t.progress.imported) + '）</p>' : '') +
      (t.lastError ? '  <p class="watch-error" title="' + esc(t.lastError) + '">' + esc(t.lastError) + '</p>' : '') +
      '  <div class="watch-card-foot">' +
      '    <button class="btn btn-ghost btn-sm" data-act="open" type="button" title="查看这个来源边界下的素材">查看 ' + esc(stats.assets) + ' 条</button>' +
      '    <button class="btn btn-ghost btn-sm" data-act="run" type="button" title="立即巡检一次"' + (running ? ' disabled' : '') + '>' + (running ? '运行中' : '更新') + '</button>' +
      '    <button class="btn btn-ghost btn-sm" data-act="toggle" type="button" title="' + (t.enabled ? '暂停定时巡检' : '恢复定时巡检') + '">' + (t.enabled ? '暂停' : '启用') + '</button>' +
      '    <button class="btn btn-ghost btn-sm' + (state.armed === t.id ? ' is-danger' : '') + '" data-act="remove" type="button" title="移出监控（已导入的素材不受影响）">' +
      (state.armed === t.id ? '确认移出？' : '移除') + '</button>' +
      '  </div>' +
      '</article>';
  }

  function render() {
    if (!state.targets.length) {
      els.list.innerHTML = '<p class="watch-empty">还没有监控对象。贴一个 UP 主的空间链接、选一个已在 albums.json 里声明的收藏夹，或者选「Midjourney 探索榜」，选好间隔加进来就行。</p>';
      els.sideCount.hidden = true;
      return;
    }
    els.list.innerHTML = state.targets.map(cardHtml).join('');
    els.sideCount.hidden = false;
    els.sideCount.textContent = String(state.targets.length);
  }

  /** 作者标签页：三个平台同一套卡片。只有 B站 能勾选加进监控（space 巡检只有 B站，见 ADR 0025）。 */
  function uploaderHint(text, isError) {
    els.uploaderHint.textContent = text || '';
    els.uploaderHint.hidden = !text;
    els.uploaderHint.classList.toggle('is-error', !!isError);
  }

  var UPLOADER_NOTE = {
    bilibili: '「视频转录」里出现过的 B站 UP 主，按视频数排序。勾选即加入来源监控（每 12 小时、自动抓 AI 字幕、导入「视频转录」）。',
    xiaohongshu: '「视频转录」里出现过的小红书作者，按视频数排序。目前只统计、还不能按人巡检（勾选框是灰的）。',
    douyin: '「视频转录」里出现过的抖音作者，按视频数排序。目前只统计、还不能按人巡检（勾选框是灰的）。'
  };

  function renderUploaderNote() {
    els.note.textContent = UPLOADER_NOTE[state.uploaderPlatform] || '';
  }

  function setTab(name) {
    state.tab = name === 'uploaders' ? 'uploaders' : 'targets';
    var isUploaders = state.tab === 'uploaders';
    els.targetsPanel.hidden = isUploaders;
    els.uploadersPanel.hidden = !isUploaders;
    [].forEach.call(els.tabs, function (btn) {
      var on = btn.getAttribute('data-watch-tab') === state.tab;
      btn.classList.toggle('is-active', on);
      btn.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    if (isUploaders) { renderUploaderNote(); loadUploaders(); }
  }

  /** 平台只切一个过滤，卡片 / 搜索 / 排序全共用；每个平台的结果缓存在 state.uploaders。 */
  function setPlatform(name) {
    state.uploaderPlatform = UPLOADER_NOTE[name] ? name : 'bilibili';
    [].forEach.call(els.platforms, function (btn) {
      btn.setAttribute('aria-pressed', btn.getAttribute('data-uploader-platform') === state.uploaderPlatform ? 'true' : 'false');
    });
    renderUploaderNote();
    uploaderHint('');
    loadUploaders();
  }

  function loadUploaders(force) {
    var platform = state.uploaderPlatform;
    if (!force && state.uploaders[platform]) { renderUploaders(); return; }
    api('/api/watch/uploaders?collection=视频转录&platform=' + encodeURIComponent(platform)).then(function (res) {
      if (!res.ok) throw new Error((res.body && res.body.error) || '读取作者失败');
      state.uploaders[platform] = res.body.uploaders || [];
      // 拉回来的时候可能已经切到别的平台了，别拿旧结果盖新页。
      if (state.uploaderPlatform !== platform) return;
      renderUploaders();
    }).catch(function (err) { uploaderHint(err.message, true); });
  }

  /** 卡片和监控对象对得上：知道 mid 就按 mid，不知道就按名字；名字对不上时再勾一次会撞 409，照样认。 */
  function targetOfUploader(u) {
    return state.targets.filter(function (t) {
      if (t.kind !== 'space' || t.platform !== 'bilibili') return false;
      return u.mid ? String(t.sourceId) === String(u.mid) : t.name === u.author;
    })[0] || null;
  }

  function uploaderCard(u) {
    var platform = state.uploaderPlatform;
    var canAdd = platform === 'bilibili';
    var target = canAdd ? targetOfUploader(u) : null;
    var adding = !!state.adding[u.author];
    var pickTitle = !canAdd ? (PLATFORM_LABEL[platform] || platform) + '还没有按人巡检'
      : target ? '已在监控列表里' : '勾选加入监控';
    return '<article class="watch-card uploader-card' + (target ? ' is-watched' : '') + '"' +
      ' data-author="' + esc(u.author) + '"' + (target ? ' data-target="' + target.id + '"' : '') +
      ' data-bvid="' + esc(u.bvid || '') + '">' +
      '  <div class="uploader-top">' +
      '    <label class="uploader-pick" title="' + esc(pickTitle) + '">' +
      '      <input type="checkbox" data-act="add"' + (target ? ' checked' : '') +
      (target || adding || !canAdd ? ' disabled' : '') + '>' +
      '    </label>' +
      '    <div class="watch-head">' +
      '      <p class="watch-title" title="' + esc(u.author) + '">' + esc(u.author) + '</p>' +
      '      <p class="watch-meta">' + esc(PLATFORM_LABEL[platform] || platform) +
      (u.mid ? ' · mid ' + esc(u.mid) : '') + (adding ? ' · 解析中…' : '') + '</p>' +
      '    </div>' +
      (target ? '<span class="watch-status is-ok">已监控</span>' : '') +
      '  </div>' +
      '  <dl class="watch-stats">' +
      stat(u.assets, '视频') + stat(u.withBody, '有正文') + stat(fmtShort(u.last), '最新') + stat(fmtShort(u.first), '最早') +
      '  </dl>' +
      '</article>';
  }

  function renderUploaders() {
    var platform = state.uploaderPlatform;
    var all = state.uploaders[platform];
    if (!all) return; // 还没拉回来，别先画一屏空态
    var query = state.uploaderFilter;
    var list = all.filter(function (u) {
      return !query || u.author.toLowerCase().indexOf(query) !== -1;
    });
    var label = PLATFORM_LABEL[platform] || platform;
    els.uploaderCount.textContent = list.length === all.length
      ? all.length + ' 位'
      : list.length + ' / ' + all.length + ' 位';
    els.uploaderList.innerHTML = all.length
      ? (list.map(uploaderCard).join('') || '<p class="watch-empty">没有匹配的作者。</p>')
      : '<p class="watch-empty">「视频转录」里还没有' + esc(label) + '作者：先同步一个' + esc(label) + '收藏夹，这里就会出现作者卡片。</p>';
  }

  /** 勾选 = 加入监控：服务端用这条视频现场换 mid，再建空间监控对象。 */
  function addUploader(card, input) {
    var author = card.getAttribute('data-author');
    if (state.adding[author]) return;
    state.adding[author] = true;
    if (input) input.disabled = true;
    uploaderHint('正在解析「' + author + '」的 UP 主空间…');
    api('/api/watch', {
      method: 'POST',
      body: JSON.stringify({ kind: 'space', platform: 'bilibili', bvid: card.getAttribute('data-bvid') || '', name: author, collection: '视频转录' })
    }).then(function (res) {
      delete state.adding[author];
      var error = (res.body && res.body.error) || '';
      if (res.ok) {
        uploaderHint('已加入监控「' + ((res.body.target && res.body.target.name) || author) + '」，第一次巡检会把历史投稿补进来。');
      } else {
        // 已经在监控列表里：刷新一下卡片就会显示「已监控」，别当失败吓人。
        uploaderHint(error || '加入失败', error.indexOf('已经在监控列表') === -1);
      }
      return load();
    }).then(function () {
      if (state.tab === 'uploaders') renderUploaders();
    }).catch(function (err) {
      delete state.adding[author];
      uploaderHint(err.message, true);
      if (state.tab === 'uploaders') renderUploaders();
    });
  }

  function renderLogin() {
    // 登录态按平台各查各的：空间巡检要 B站，小红书收藏夹要小红书；抖音读本地产物，不需要登录。
    var bili = !!state.login.bilibili;
    var xhs = !!state.login.xiaohongshu;
    els.cookie.textContent = '登录态 B站 ' + (bili ? '✓' : '✗') + ' · 小红书 ' + (xhs ? '✓' : '✗');
    var needXhs = state.targets.some(function (t) { return t.platform === 'xiaohongshu'; });
    var needsBili = state.targets.some(function (t) { return t.platform === 'bilibili' && t.kind === 'space'; });
    els.cookie.classList.toggle('is-bad', (needsBili && !bili) || (needXhs && !xhs));
  }

  function load() {
    return api('/api/watch').then(function (res) {
      if (!res.ok) throw new Error(res.body.error || '读取监控列表失败');
      state.targets = res.body.targets || [];
      state.albums = res.body.albums || [];
      state.login = res.body.login || {};
      renderLogin();
      renderAlbums();
      render();
      // 两个请求是并行的：UP 主那页可能先画好，监控列表到了要补一遍「已监控」。
      if (state.tab === 'uploaders') renderUploaders();
      schedulePoll();
      return state.targets;
    }).catch(function (err) { hint(err.message, true); });
  }

  /** 有任务在跑就每 3 秒刷新一次，直到全部跑完（最多 4 分钟）。 */
  function schedulePoll() {
    if (state.pollTimer) { clearTimeout(state.pollTimer); state.pollTimer = null; }
    var running = state.targets.some(function (t) { return t.lastStatus === 'running'; });
    if (!running) return;
    state.pollTimer = setTimeout(function () { load(); }, 3000);
  }

  /** 打开「来源素材」浮层：列表本体在 app.js（列与排序和素材库列表共用一套）。 */
  function openDetail(id) {
    var target = state.targets.filter(function (t) { return t.id === Number(id); })[0];
    if (target && window.AtlasWatchDetail) window.AtlasWatchDetail.open(target);
  }

  function act(id, action) {
    if (action === 'open') { openDetail(id); return null; }
    if (action !== 'remove' && state.armed !== null) { state.armed = null; render(); }
    if (action === 'run') {
      return api('/api/watch/' + id + '/run', { method: 'POST' }).then(function () {
        hint('已开始巡检，跑完会显示新增条数。');
        load();
      });
    }
    if (action === 'toggle') {
      var target = state.targets.filter(function (t) { return t.id === Number(id); })[0];
      if (!target) return null;
      return api('/api/watch/' + id, {
        method: 'PATCH', body: JSON.stringify({ enabled: !target.enabled })
      }).then(load);
    }
    if (action === 'remove') {
      // 不用 window.confirm：内嵌 webview 会把它静默吞掉（返回 false），按钮看起来"没反应"。
      if (state.armed !== Number(id)) {
        state.armed = Number(id);
        render();
        hint('再点一次「确认移除」（10 秒内有效）。已导入的素材不受影响。');
        if (state.armTimer) clearTimeout(state.armTimer);
        state.armTimer = setTimeout(function () { state.armed = null; render(); }, 10000);
        return null;
      }
      state.armed = null;
      return api('/api/watch/' + id, { method: 'DELETE' }).then(function (res) {
        if (!res.ok) { hint((res.body && res.body.error) || '移除失败', true); return; }
        hint('已移出监控，素材还在库里。');
        load();
      });
    }
    return null;
  }

  els.list.addEventListener('click', function (e) {
    // 卡片本身可点开「来源素材」；卡片里的按钮各做各的，外链照常跳。
    if (e.target.closest('a')) return;
    var card = e.target.closest('.watch-card');
    if (!card) return;
    var btn = e.target.closest('button[data-act]');
    if (!btn) { openDetail(card.getAttribute('data-id')); return; }
    act(card.getAttribute('data-id'), btn.getAttribute('data-act'));
  });

  els.kind.addEventListener('change', syncForm);
  els.album.addEventListener('change', applyAlbumDefaults);

  els.form.addEventListener('submit', function (e) {
    e.preventDefault();
    var picked = kindOf();
    var payload = {
      kind: picked.kind,
      platform: picked.platform,
      name: els.name.value.trim(),
      collection: els.collection.value,
      intervalHours: Number(els.interval.value),
      subtitles: els.subtitles.checked
    };
    if (picked.kind === 'board') {
      // 只有一个榜，来源与集合都由服务端定，表单里没有可填的。
    } else if (picked.kind === 'album') {
      var option = els.album.selectedOptions && els.album.selectedOptions[0];
      if (!option) { hint('先选一个收藏夹。', true); return; }
      payload.album = els.album.value;
      payload.detailLimit = Number(els.detailLimit.value);
    } else {
      var spaceUrl = els.url.value.trim();
      if (!spaceUrl) { hint('贴一个 UP 主的空间链接。', true); return; }
      payload.spaceUrl = spaceUrl;
    }
    api('/api/watch', { method: 'POST', body: JSON.stringify(payload) }).then(function (res) {
      if (!res.ok) { hint(res.body.error || '添加失败', true); return; }
      hint(picked.kind === 'board'
        ? '已添加榜单监控，第一次巡检只导榜上还没入过库的样本。'
        : picked.kind === 'album'
          ? '已添加收藏夹监控，第一次巡检只给最近的一批开详情页，之后只补新条目。'
          : '已添加，第一次巡检会把历史投稿也导进来。');
      els.form.reset();
      els.subtitles.checked = true;
      syncForm();
      load();
    });
  });

  [].forEach.call(els.tabs, function (btn) {
    btn.addEventListener('click', function () { setTab(btn.getAttribute('data-watch-tab')); });
  });

  [].forEach.call(els.platforms, function (btn) {
    btn.addEventListener('click', function () { setPlatform(btn.getAttribute('data-uploader-platform')); });
  });

  els.uploaderSearch.addEventListener('input', function () {
    state.uploaderFilter = els.uploaderSearch.value.trim().toLowerCase();
    renderUploaders();
  });

  els.uploaderList.addEventListener('change', function (e) {
    var input = e.target.closest('input[data-act="add"]');
    if (!input) return;
    var card = input.closest('.uploader-card');
    if (card) addUploader(card, input);
  });

  // 已监控的卡片点开「来源素材」；勾选框归勾选框，别把点它当成点卡片。
  els.uploaderList.addEventListener('click', function (e) {
    if (e.target.closest('.uploader-pick')) return;
    var card = e.target.closest('.uploader-card');
    if (!card) return;
    var id = card.getAttribute('data-target');
    if (id) openDetail(id);
  });

  els.refresh.addEventListener('click', function () {
    load();
    if (state.tab === 'uploaders') loadUploaders(true);
  });

  function open() {
    view.hidden = false;
    if (main) main.classList.add('is-monitor');
    renderCollections();
    syncForm();
    load();
    setTab(state.tab);
  }

  function close() {
    view.hidden = true;
    if (main) main.classList.remove('is-monitor');
    if (state.pollTimer) { clearTimeout(state.pollTimer); state.pollTimer = null; }
  }

  // 左侧点任何素材范围/集合，就回到素材列表，避免"看着监控以为在看素材"。
  document.addEventListener('click', function (e) {
    if (view.hidden) return;
    if (e.target.closest('[data-scope]') || e.target.closest('#sideCollections')) close();
  });
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && !view.hidden) close();
  });

  window.AtlasMonitor = { open: open, close: close, refresh: load };
})();
