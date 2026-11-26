(function () {
  var D = window.AtlasData;
  var T = window.AtlasThumb;
  var S = window.AtlasStore;

  function $(sel, root) { return (root || document).querySelector(sel); }

  var els = {
    crumbType: $('#crumbType'),
    crumbTitle: $('#crumbTitle'),
    stageName: $('#stageName'),
    stageCanvas: $('#stageCanvas'),
    stageFoot: $('#stageFoot'),
    inspector: $('#inspector'),
    zoomVal: $('#zoomVal'),
    toast: $('#toast'),
    live: $('#live'),
    themeToggle: $('#themeToggle'),
    prevBtn: $('#prevBtn'),
    nextBtn: $('#nextBtn')
  };

  var ICON = {
    sun: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><circle cx="12" cy="12" r="4"/><path d="M12 3v2M12 19v2M3 12h2M19 12h2M5.6 5.6l1.4 1.4M17 17l1.4 1.4M18.4 5.6L17 7M7 17l-1.4 1.4"/></svg>',
    moon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M20 14.5A8 8 0 0 1 9.5 4a7.5 7.5 0 1 0 10.5 10.5Z"/></svg>',
    star: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"><path d="M12 4l2.4 4.9 5.4.8-3.9 3.8.9 5.4-4.8-2.6-4.8 2.6.9-5.4L4.2 9.7l5.4-.8Z"/></svg>',
    download: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M12 4v10m0 0l-4-4m4 4l4-4M5 19h14"/></svg>',
    link: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><path d="M10 14a4 4 0 0 0 5.7 0l2.6-2.6a4 4 0 0 0-5.7-5.7L11.4 7"/><path d="M14 10a4 4 0 0 0-5.7 0l-2.6 2.6a4 4 0 0 0 5.7 5.7L12.6 17"/></svg>',
    path: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7h4.5l2 2H20v9a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1Z"/></svg>',
    close: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg>',
    play: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M8 5.5v13l11-6.5Z"/></svg>',
    pause: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M7 5h3.5v14H7zM13.5 5H17v14h-3.5z"/></svg>',
    info: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><circle cx="12" cy="12" r="8"/><path d="M12 11v5M12 8h.01"/></svg>',
    alert: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><path d="M12 4l8 14H4Z"/><path d="M12 10v4M12 17h.01"/></svg>'
  };

  var params = new URLSearchParams(location.search);
  var requested = params.get('id');
  var asset = null;
  var zoom = 1;
  var docPage = 1;
  var frameIndex = 0;
  var version = '';
  var playing = false;
  var playTimer = null;
  var playPos = 0;
  var toastTimer = null;

  function esc(s) {
    return String(s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function toast(msg, kind) {
    els.toast.innerHTML = '<span class="dot ' + (kind === 'error' ? 'dot-danger' : kind === 'star' ? 'dot-warn' : 'dot-ok') + '"></span><span>' + esc(msg) + '</span>';
    els.toast.classList.add('is-open');
    els.live.textContent = msg;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { els.toast.classList.remove('is-open'); }, 2600);
  }

  function parseDate(iso) {
    var p = String(iso).split('T');
    var d = p[0].split('-').map(Number);
    var t = (p[1] || '00:00:00').split(':').map(Number);
    return new Date(d[0], d[1] - 1, d[2], t[0] || 0, t[1] || 0, t[2] || 0);
  }

  function pad(n) { return n < 10 ? '0' + n : '' + n; }

  function shiftDays(iso, days) {
    var d = parseDate(iso);
    d.setDate(d.getDate() + days);
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + 'T' + pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds());
  }

  function meta(a) { return D.TYPE_META[a.type]; }

  function statusPill(a) {
    if (a.status === 'ready') return '<span class="status-pill ok"><span class="dot dot-ok"></span>已就绪</span>';
    if (a.status === 'processing') return '<span class="status-pill processing"><span class="dot dot-warn"></span>转码中</span>';
    return '<span class="status-pill error"><span class="dot dot-danger"></span>预览失败</span>';
  }

  function versionList(a) {
    var n = parseInt(String(a.version).replace(/[^0-9]/g, ''), 10) || 1;
    var out = [];
    for (var i = n; i >= Math.max(1, n - 2); i--) {
      out.push({
        v: 'v' + i,
        note: i === n ? '当前版本 · 原始文件' : '历史版本 · 已归档',
        when: shiftDays(a.updatedAt, -(n - i) * 3)
      });
    }
    return out;
  }

  function usageList(a) {
    var last = a.lastUsed || a.updatedAt;
    var col = a.collection || '未分类';
    return [
      { when: last, what: '引用到「' + col + '」栏目' },
      { when: shiftDays(last, -4), what: '被内容《' + a.title + ' 使用说明》引用' },
      { when: shiftDays(last, -11), what: '用于「' + col + '」封面' },
      { when: a.createdAt, what: '上传到素材库' }
    ];
  }

  function sourceHTML(src) {
    if (!src) return '<span class="is-empty">—</span>';
    if (/^https?:\/\//i.test(src)) {
      return '<a href="' + esc(src) + '" target="_blank" rel="noopener noreferrer">' + esc(src) + '</a>';
    }
    return esc(src);
  }

  function colorStrip(current) {
    return '<div class="color-row">' + D.PALETTES.map(function (k) {
      var on = k === current;
      return '<span class="swatch" title="' + D.colorLabel(k) + '" style="--sw: var(--art-' + k + '-light);' +
        (on ? 'box-shadow: 0 0 0 2px var(--bg), 0 0 0 4px var(--steel);' : 'opacity: .45;') +
        '"><span class="sr-only">' + D.colorLabel(k) + '</span></span>';
    }).join('') + '</div>';
  }

  function relatedAssets(a) {
    return S.assets().filter(function (x) { return x.id !== a.id; })
      .map(function (x) {
        var score = 0;
        if (x.collection === a.collection) score += 3;
        if (x.type === a.type) score += 2;
        a.tags.forEach(function (t) { if (x.tags.indexOf(t) !== -1) score += 1; });
        return { a: x, score: score };
      })
      .sort(function (p, q) { return q.score - p.score; })
      .slice(0, 3)
      .map(function (o) { return o.a; });
  }

  function toSeconds(str) {
    var p = String(str || '0:00').split(':').map(Number);
    if (p.length === 3) return p[0] * 3600 + p[1] * 60 + p[2];
    if (p.length === 2) return p[0] * 60 + p[1];
    return p[0] || 0;
  }

  function clock(sec) {
    sec = Math.max(0, Math.floor(sec));
    var m = Math.floor(sec / 60);
    var s = sec % 60;
    return pad(m) + ':' + pad(s);
  }

  function applyTheme(theme) {
    document.documentElement.setAttribute('data-theme', theme);
    try { localStorage.setItem('atlas:theme', theme); } catch (e) {}
    els.themeToggle.setAttribute('aria-pressed', theme === 'light' ? 'true' : 'false');
    els.themeToggle.setAttribute('aria-label', theme === 'light' ? '切换到深色主题' : '切换到浅色主题');
    els.themeToggle.innerHTML = theme === 'light' ? ICON.moon : ICON.sun;
  }

  function initTheme() {
    var saved = null;
    try { saved = localStorage.getItem('atlas:theme'); } catch (e) {}
    applyTheme(saved === 'light' ? 'light' : 'dark');
    els.themeToggle.addEventListener('click', function () {
      var next = document.documentElement.getAttribute('data-theme') === 'light' ? 'dark' : 'light';
      applyTheme(next);
    });
  }

  function applyZoom() {
    els.stageCanvas.style.transform = 'scale(' + zoom + ')';
    els.zoomVal.textContent = Math.round(zoom * 100) + '%';
  }

  // 帧的取值就是帧序号（生图集）或构图种子（种子素材）；服务端托管的走 /api/thumb?frame=N。
  function frameAsset(frameValue, idx) {
    return {
      id: asset.id, art: frameValue, frame: typeof idx === 'number' ? idx : 0,
      remote: isRemoteAsset(asset) && asset.thumb !== 'none',
      type: asset.type, status: asset.status,
      dims: asset.dims, pages: asset.pages, ext: asset.ext, duration: asset.duration, src: asset.src
    };
  }

  function isRemoteAsset(a) {
    if (!a) return false;
    if (a.remote) return true;
    return !!(a.origin && a.origin.system && a.origin.system !== 'seed');
  }

  function dimsRatio(a) {
    var m = /(\d+)\s*[×x]\s*(\d+)/.exec(String(a.dims || ''));
    if (m) {
      var w = Number(m[1]);
      var h = Number(m[2]);
      if (w > 0 && h > 0) return Math.min(4, Math.max(0.2, w / h));
    }
    return 4 / 3;
  }

  function renderImageStage() {
    var frames = D.framesOf(asset);
    if (frameIndex > frames.length - 1) frameIndex = 0;
    els.stageCanvas.innerHTML = '<div class="stage-frames">' +
      T.media(frameAsset(frames[frameIndex], frameIndex), { large: true }) +
      (frames.length > 1 ? '<div class="frame-strip" role="group" aria-label="多图素材的帧">' + frames.map(function (art, i) {
        return '<button type="button" data-frame="' + i + '" aria-pressed="' + (i === frameIndex ? 'true' : 'false') +
          '" aria-label="第 ' + (i + 1) + ' 张">' + T.art(frameAsset(art, i)) + '</button>';
      }).join('') + '</div>' : '') +
      '</div>';
    var media = els.stageCanvas.querySelector('.media');
    if (media && asset.src) media.style.aspectRatio = dimsRatio(asset);
  }

  // 复制任意文本（copyText 会把文本当 URL 解析，提示词不能走那条）。
  function copyRaw(text) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      return navigator.clipboard.writeText(text).then(function () { return true; }).catch(function () { return legacyCopy(text); });
    }
    return Promise.resolve(legacyCopy(text));
  }

  // 文件地址只能由服务端给（种子素材的绝对路径浏览器不知道）；文件不在就报错，不复制坏路径。
  function copyFilePath(target, btn) {
    fetch('/api/assets/' + encodeURIComponent(target.id) + '/file-path')
      .then(function (res) {
        return res.json().catch(function () { return {}; }).then(function (data) {
          if (!res.ok) throw new Error(data.error || '原始文件不存在');
          return data.path;
        });
      })
      .then(function (filePath) {
        if (btn) btn.title = filePath;
        return copyRaw(filePath).then(function (ok) {
          toast(ok ? '已复制文件地址' : '复制失败，请手动复制：' + filePath, ok ? '' : 'error');
        });
      })
      .catch(function (err) { toast(err.message, 'error'); });
  }

  function renderArticleStage() {
    var p1 = '这篇图文围绕「' + asset.title + '」组织，来自「' + asset.collection + '」集合。编辑保留了原始裁切与留白，方便直接放进栏目页。';
    var p2 = '正文建议沿用现有的段落节奏：先给出场景，再展开细节，最后落到可执行的下一步。图片说明保持一行，避免与图注重复。';
    var artAsset = { id: asset.id, art: asset.art, type: 'image', status: asset.status };
    els.stageCanvas.innerHTML =
      '<div class="longform">' +
        '<span class="kicker">' + meta(asset).en + ' · ' + esc(asset.collection) + '</span>' +
        '<h2>' + esc(asset.title) + '</h2>' +
        '<p>' + esc(p1) + '</p>' +
        '<div class="lf-art">' + T.art(artAsset) + '</div>' +
        '<span class="caption">图 1 · ' + esc(asset.title) + '</span>' +
        '<p>' + esc(p2) + '</p>' +
        '<p>' + esc(asset.desc) + '</p>' +
      '</div>';
  }

  function docParagraphs(a, page) {
    var blocks = [
      [a.desc, '本文件属于「' + a.collection + '」集合，保留原始排版与页边距。需要引用时，请连同版本号一起标注。'],
      ['一、适用范围', '适用于「' + a.collection + '」相关的栏目、专题与对外说明。文中出现的图片、表格与链接均以当前版本为准。'],
      ['二、执行要点', '先确认引用位置与尺寸，再按页面栅格放置内容。若需要二次编辑，请从原始文件导出，不要直接修改预览图。'],
      ['三、版本与归档', '每次对外发布前更新版本号，并在使用记录中补充引用位置。历史版本保留在素材库中，不随发布删除。'],
      ['附：检查清单', '确认尺寸与留白、确认文字未被裁切、确认引用位置与授权范围一致。检查完成后即可进入发布流程。']
    ];
    return blocks[(page - 1) % blocks.length];
  }

  function renderDocStage() {
    var pages = asset.pages || 3;
    if (docPage > pages) docPage = pages;
    var paras = docParagraphs(asset, docPage);
    els.stageCanvas.innerHTML =
      '<div class="doc-page">' +
        '<div class="doc-head"><span>ATLAS / 文档</span><span>' + esc(asset.id) + '</span></div>' +
        '<h2>' + esc(docPage === 1 ? asset.title : asset.title + ' · 续') + '</h2>' +
        paras.map(function (t) { return '<p>' + esc(t) + '</p>'; }).join('') +
        '<div class="doc-rule"></div>' +
        '<div class="doc-foot">第 ' + docPage + ' 页 / 共 ' + pages + ' 页 · ' + esc(asset.collection) + '</div>' +
      '</div>';
  }

  function renderVideoStage() {
    var dur = toSeconds(asset.duration) || 180;
    els.stageCanvas.innerHTML =
      '<div class="player">' +
        '<div class="play" id="playOverlay" role="button" tabindex="0" aria-label="播放预览"><i>' + ICON.play + '</i></div>' +
        T.media(asset, { large: true }) +
        '<div class="player-bar">' +
          '<button type="button" id="playBtn" aria-label="播放">' + ICON.play + '</button>' +
          '<div class="track" id="track" role="slider" tabindex="0" aria-label="播放进度" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0"><span id="progress"></span></div>' +
          '<span class="time" id="time">00:00 / ' + esc(asset.duration || clock(dur)) + '</span>' +
        '</div>' +
      '</div>';

    var innerPlay = els.stageCanvas.querySelector('.media .play');
    if (innerPlay) innerPlay.remove();

    var overlay = $('#playOverlay');
    var btn = $('#playBtn');
    var track = $('#track');
    var progress = $('#progress');
    var time = $('#time');

    function paint() {
      var pct = Math.min(100, playPos / dur * 100);
      progress.style.width = pct + '%';
      time.textContent = clock(playPos) + ' / ' + (asset.duration || clock(dur));
      track.setAttribute('aria-valuenow', String(Math.round(pct)));
    }

    function stop() {
      playing = false;
      clearInterval(playTimer);
      playTimer = null;
      btn.innerHTML = ICON.play;
      btn.setAttribute('aria-label', '播放');
      overlay.style.display = 'grid';
    }

    function toggle() {
      if (playing) { stop(); return; }
      if (playPos >= dur) playPos = 0;
      playing = true;
      btn.innerHTML = ICON.pause;
      btn.setAttribute('aria-label', '暂停');
      overlay.style.display = 'none';
      playTimer = setInterval(function () {
        playPos += 0.25;
        if (playPos >= dur) { playPos = dur; paint(); stop(); return; }
        paint();
      }, 250);
    }

    overlay.addEventListener('click', toggle);
    overlay.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(); }
    });
    btn.addEventListener('click', toggle);
    track.addEventListener('click', function (e) {
      var r = track.getBoundingClientRect();
      playPos = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)) * dur;
      paint();
    });
    track.addEventListener('keydown', function (e) {
      if (e.key === 'ArrowRight') { playPos = Math.min(dur, playPos + 5); paint(); }
      if (e.key === 'ArrowLeft') { playPos = Math.max(0, playPos - 5); paint(); }
    });
    paint();
  }

  function renderStage() {
    if (asset.type === 'video') renderVideoStage();
    else if (asset.type === 'article') renderArticleStage();
    else if (asset.type === 'doc') renderDocStage();
    else renderImageStage();
    applyZoom();
  }

  function renderFoot() {
    if (asset.type === 'doc') {
      var pages = asset.pages || 3;
      var html = '<div class="page-rail">';
      for (var i = 1; i <= pages; i++) {
        html += '<button type="button" data-page="' + i + '" aria-pressed="' + (i === docPage ? 'true' : 'false') + '" aria-label="第 ' + i + ' 页">' +
          '<span class="mini"><i></i><i></i><i></i><i></i><i></i></span><span class="pnum">' + i + '</span></button>';
      }
      html += '</div><span class="vnote">' + pages + ' 页 · ' + esc(asset.dims) + '</span>';
      els.stageFoot.innerHTML = html;
      return;
    }

    var list = versionList(asset);
    els.stageFoot.innerHTML = '<span class="vlabel">版本</span>' +
      list.map(function (v) {
        return '<button class="vchip' + (v.v === version ? ' is-active' : '') + '" type="button" data-version="' + v.v + '">' + v.v + (v.v === version ? ' · 当前' : '') + '</button>';
      }).join('') +
      '<span class="vnote">' + esc(version) + ' · ' + D.timeAgo(asset.updatedAt) + '</span>';
  }

  function renderInspector() {
    var on = S.isFavorite(asset.id);
    var html = '';

    html += '<div class="insp-head">' +
      '<div class="type-row"><span>' + meta(asset).en + '</span><span>·</span><span>' + esc(asset.ext) + '</span>' + statusPill(asset) + '</div>' +
      '<h1>' + esc(asset.title) + '</h1>' +
      '<div class="id">' + esc(asset.id) + ' · ' + esc(asset.version) + '</div>' +
      '</div>';

    html += '<div class="insp-actions">' +
      '<button class="btn btn-primary btn-sm" type="button" data-act="download">' + ICON.download + '下载原文件</button>' +
      '<button class="btn btn-secondary btn-sm" type="button" data-act="copy">' + ICON.link + '复制链接</button>' +
      '<button class="btn btn-secondary btn-sm" type="button" data-act="copy-path" title="复制原始文件在磁盘上的完整路径">' + ICON.path + '复制文件地址</button>' +
      '<button class="btn btn-secondary btn-sm" type="button" data-act="fav" aria-pressed="' + on + '">' + ICON.star + (on ? '已收藏' : '收藏') + '</button>' +
      '</div>';

    if (asset.status === 'error') {
      html += '<div class="detail-foot-note" style="border-color:color-mix(in oklch, var(--danger) 40%, var(--border));">' + ICON.alert +
        '<span style="flex:1;color:var(--muted);">预览生成失败，原始文件完整。可以回到素材库重新生成缩略图。</span></div>';
    } else if (asset.status === 'processing') {
      html += '<div class="detail-foot-note">' + ICON.info +
        '<span style="flex:1;color:var(--muted);">正在转码并生成预览与字幕，完成后会通知你。</span></div>';
    }

    html += '<section><div class="sec-title"><span>元数据</span><span>' + esc(asset.collection || '未分类') + '</span></div>' +
      '<dl class="meta-list">' +
        '<dt>类型</dt><dd>' + meta(asset).label + ' · ' + esc(asset.ext) + '</dd>' +
        '<dt>集合</dt><dd>' + esc(asset.collection || '未分类') + '</dd>' +
        '<dt>尺寸</dt><dd>' + esc(asset.dims) + '</dd>' +
        '<dt>大小</dt><dd>' + D.formatBytes(asset.bytes) + '</dd>' +
        (D.frameCount(asset) > 1 ? '<dt>张数</dt><dd>' + D.frameCount(asset) + ' 张</dd>' : '') +
        (asset.type === 'video' ? '<dt>时长</dt><dd>' + esc(asset.duration || '—') + '</dd>' : '') +
        ((asset.type === 'doc' || asset.type === 'article') ? '<dt>页数</dt><dd>' + (asset.pages || 1) + ' 页</dd>' : '') +
        '<dt>创建</dt><dd>' + D.fullDate(asset.createdAt) + '</dd>' +
        '<dt>更新</dt><dd>' + D.fullDate(asset.updatedAt) + '</dd>' +
        '<dt>上传者</dt><dd>' + esc(asset.author) + '</dd>' +
        (asset.credit ? '<dt>署名</dt><dd>' + esc(asset.credit) + '</dd>' : '') +
        (asset.license ? '<dt>授权</dt><dd>' + esc(asset.license) + '</dd>' : '') +
        '<dt>来源</dt><dd>' + sourceHTML(asset.source) + '</dd>' +
        '<dt>引用</dt><dd>' + asset.uses + ' 次 · 最近 ' + D.timeAgo(asset.lastUsed || asset.updatedAt) + '</dd>' +
      '</dl></section>';

    var colorKey = D.colorOf(asset);
    if (colorKey) {
      html += '<section><div class="sec-title"><span>色系</span><span>' + D.colorLabel(colorKey) + '</span></div>' +
        colorStrip(colorKey) +
        '<a class="btn btn-ghost btn-sm" href="index.html?color=' + encodeURIComponent(colorKey) + '">在素材库中按此色系查看</a></section>';
    }

    html += '<section><div class="sec-title">描述</div><p class="note">' + esc(asset.desc) + '</p></section>';

    if (asset.prompt) {
      html += '<section><div class="sec-title"><span>提示词</span>' +
        '<button class="btn btn-ghost btn-sm" type="button" data-act="copy-prompt">复制</button></div>' +
        '<pre class="prompt-block">' + esc(asset.prompt) + '</pre></section>';
    }

    if (asset.body) {
      html += '<section><div class="sec-title"><span>正文</span>' +
        '<button class="btn btn-ghost btn-sm" type="button" data-act="copy-body">复制</button></div>' +
        '<pre class="prompt-block body-block">' + esc(asset.body) + '</pre></section>';
    }

    html += '<section><div class="sec-title"><span>标签</span><span>' + asset.tags.length + ' 个</span></div>' +
      '<div class="tag-edit" id="tagEdit">' +
        asset.tags.map(function (t) {
          return '<span class="tag">' + esc(t) + '<button type="button" data-remove-tag="' + esc(t) + '" aria-label="移除标签 ' + esc(t) + '">' + ICON.close + '</button></span>';
        }).join('') +
        '<button class="tag-add" type="button" data-add-tag>+ 标签</button>' +
      '</div></section>';

    html += '<section><div class="sec-title"><span>版本历史</span><span>' + esc(asset.version) + '</span></div>' +
      versionList(asset).map(function (v) {
        return '<div class="version"><span class="vnum">' + v.v + '</span><span class="vnote">' + esc(v.note) + '</span><span class="when">' + D.timeAgo(v.when) + '</span></div>';
      }).join('') + '</section>';

    html += '<section><div class="sec-title"><span>使用记录</span><span>' + asset.uses + ' 次</span></div><div class="usage">' +
      usageList(asset).map(function (u) {
        return '<div class="usage-row"><span class="when">' + D.timeAgo(u.when) + '</span><span class="what">' + esc(u.what) + '</span></div>';
      }).join('') + '</div></section>';

    var rel = relatedAssets(asset);
    html += '<section><div class="sec-title"><span>相关素材</span><span>' + rel.length + ' 项</span></div><div class="related">' +
      rel.map(function (r) {
        return '<button type="button" data-go="' + r.id + '" title="' + esc(r.title) + '">' + T.mini(r) + '<span class="rt">' + esc(r.title) + '</span></button>';
      }).join('') + '</div></section>';

    html += '<a class="btn btn-secondary btn-sm" href="index.html?id=' + encodeURIComponent(asset.id) + '">在素材库中查看</a>';

    els.inspector.innerHTML = html;
  }

  function renderAll() {
    document.title = asset.title + ' · Atlas';
    els.crumbType.textContent = meta(asset).label;
    els.crumbTitle.textContent = asset.title;
    els.stageName.textContent = asset.ext + ' · ' + D.formatBytes(asset.bytes) + (asset.dims ? ' · ' + asset.dims : '');
    docPage = 1;
    frameIndex = 0;
    renderStage();
    renderFoot();
    renderInspector();
    updateNav();
  }

  function renderMissing() {
    document.title = '未找到素材 · Atlas';
    els.crumbTitle.textContent = '未找到素材';
    els.stageName.textContent = '未找到素材';
    els.stageCanvas.innerHTML = '';
    els.stageFoot.innerHTML = '';
    els.inspector.innerHTML = '<div class="detail-missing"><div class="panel">' +
      '<span class="mono">404 / NOT FOUND</span>' +
      '<h1>这项素材不在库里</h1>' +
      '<p>链接可能已经失效，或素材已被移入回收站。回到素材库可以继续浏览全部内容。</p>' +
      '<a class="btn btn-primary btn-sm" href="index.html">返回素材库</a>' +
      '</div></div>';
  }

  function updateNav() {
    var list = S.assets();
    var idx = list.indexOf(asset);
    els.prevBtn.disabled = idx <= 0;
    els.nextBtn.disabled = idx === -1 || idx >= list.length - 1;
  }

  function go(offset) {
    if (!asset) return;
    var list = S.assets();
    var idx = list.indexOf(asset);
    var next = list[idx + offset];
    if (next) location.href = 'asset-detail.html?id=' + encodeURIComponent(next.id);
  }

  function copyText(text) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      return navigator.clipboard.writeText(text).then(function () { return true; }).catch(function () { return legacyCopy(text); });
    }
    return Promise.resolve(legacyCopy(text));
  }

  function legacyCopy(text) {
    var ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    var ok = false;
    try { ok = document.execCommand('copy'); } catch (e) {}
    document.body.removeChild(ta);
    return ok;
  }

  function toggleFav() {
    var on = S.toggleFavorite(asset.id);
    renderInspector();
    toast(on ? '已收藏' : '已取消收藏', on ? 'star' : '');
  }

  function startTagInput() {
    var wrap = $('#tagEdit');
    if (!wrap) return;
    var add = wrap.querySelector('[data-add-tag]');
    if (!add) return;
    var input = document.createElement('input');
    input.type = 'text';
    input.className = 'tag-input';
    input.placeholder = '标签名';
    input.maxLength = 12;
    input.setAttribute('aria-label', '新标签名称');
    add.parentNode.replaceChild(input, add);
    input.focus();
    var done = false;
    function commit() {
      if (done) return;
      done = true;
      var v = input.value.trim();
      if (v) {
        if (S.addTag(asset.id, v)) toast('已添加标签「' + v + '」');
        else toast('标签「' + v + '」已存在', 'error');
      }
      renderInspector();
    }
    input.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') { e.preventDefault(); commit(); }
      else if (e.key === 'Escape') { done = true; renderInspector(); }
    });
    input.addEventListener('blur', commit);
  }

  function bindStatic() {
    els.prevBtn.addEventListener('click', function () { go(-1); });
    els.nextBtn.addEventListener('click', function () { go(1); });

    $('#zoomOut').addEventListener('click', function () {
      zoom = Math.max(0.5, Math.round((zoom - 0.1) * 10) / 10);
      applyZoom();
    });
    $('#zoomIn').addEventListener('click', function () {
      zoom = Math.min(2, Math.round((zoom + 0.1) * 10) / 10);
      applyZoom();
    });
    $('#zoomFit').addEventListener('click', function () { zoom = 1; applyZoom(); });

    els.stageCanvas.addEventListener('click', function (e) {
      var fb = e.target.closest('[data-frame]');
      if (!fb) return;
      frameIndex = Number(fb.getAttribute('data-frame')) || 0;
      renderImageStage();
      applyZoom();
    });

    els.stageFoot.addEventListener('click', function (e) {
      var pageBtn = e.target.closest('[data-page]');
      if (pageBtn) {
        docPage = Number(pageBtn.getAttribute('data-page'));
        renderDocStage();
        renderFoot();
        return;
      }
      var vBtn = e.target.closest('[data-version]');
      if (vBtn) {
        version = vBtn.getAttribute('data-version');
        renderFoot();
        toast('已切换到 ' + version + ' 预览');
      }
    });

    els.inspector.addEventListener('click', function (e) {
      var act = e.target.closest('[data-act]');
      if (act) {
        var kind = act.getAttribute('data-act');
        if (kind === 'download') toast('已开始下载 ' + asset.title + '.' + asset.ext.toLowerCase());
        if (kind === 'copy') {
          var url = new URL('asset-detail.html?id=' + encodeURIComponent(asset.id), location.href).href;
          copyText(url).then(function (ok) { toast(ok ? '链接已复制' : '复制失败，请手动复制地址栏链接', ok ? '' : 'error'); });
        }
        if (kind === 'copy-prompt') {
          copyRaw(asset.prompt || '').then(function (ok) { toast(ok ? '提示词已复制' : '复制失败，请手动选择复制', ok ? '' : 'error'); });
        }
        if (kind === 'copy-body') {
          copyRaw(asset.body || '').then(function (ok) { toast(ok ? '正文已复制' : '复制失败，请手动选择复制', ok ? '' : 'error'); });
        }
        if (kind === 'copy-path') {
          copyFilePath(asset, act);
        }
        if (kind === 'fav') toggleFav();
        return;
      }
      var rm = e.target.closest('[data-remove-tag]');
      if (rm) {
        var tag = rm.getAttribute('data-remove-tag');
        S.removeTag(asset.id, tag);
        renderInspector();
        toast('已移除标签「' + tag + '」');
        return;
      }
      if (e.target.closest('[data-add-tag]')) { startTagInput(); return; }
      var goBtn = e.target.closest('[data-go]');
      if (goBtn) location.href = 'asset-detail.html?id=' + encodeURIComponent(goBtn.getAttribute('data-go'));
    });

    document.addEventListener('keydown', function (e) {
      if (e.target.closest('input, textarea, select, [contenteditable="true"]')) return;
      if (e.key === 'ArrowLeft') go(-1);
      if (e.key === 'ArrowRight') go(1);
    });

    window.addEventListener('beforeunload', function () {
      clearInterval(playTimer);
    });
  }

  initTheme();
  bindStatic();
  // 数据在本地服务端：拿到快照后再解析 id 并渲染（启动失败时 store.js 会显示说明页）。
  S.init().then(function () {
    asset = requested ? S.byId(requested) : S.assets()[0];
    if (!asset) return renderMissing();
    version = asset.version || '';
    // 提示词与正文不在列表载荷里，点开这页时补一次完整详情。
    if ('prompt' in asset && 'body' in asset) return renderAll();
    return S.detail(asset.id).then(function () {
      asset = S.byId(asset.id) || asset;
      renderAll();
    }, function () { renderAll(); });
  }).catch(function () {});
})();
