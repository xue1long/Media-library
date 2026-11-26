(function () {
  var D = window.AtlasData;
  var PALETTES = (D && D.PALETTES) || ['amber', 'steel', 'sage', 'clay', 'sand', 'ink', 'teal', 'plum'];
  var instance = 0;

  function uidFor(asset, suffix) {
    instance += 1;
    return String(asset.id).replace(/[^a-zA-Z0-9]/g, '') + (suffix || '') + '-' + instance;
  }

  function defs(uid, pal, seed) {
    var deep = 'var(--art-' + pal + '-deep)';
    var light = 'var(--art-' + pal + '-light)';
    var x1 = 8 + (seed * 17) % 40;
    var x2 = 70 + (seed * 11) % 30;
    return '<defs>' +
      '<linearGradient id="bg-' + uid + '" x1="' + x1 + '%" y1="0%" x2="' + x2 + '%" y2="100%">' +
        '<stop offset="0" style="stop-color:' + deep + '"/>' +
        '<stop offset="1" style="stop-color:' + light + ';stop-opacity:0.72"/>' +
      '</linearGradient>' +
      '<linearGradient id="sh-' + uid + '" x1="0%" y1="0%" x2="100%" y2="100%">' +
        '<stop offset="0" style="stop-color:' + light + '"/>' +
        '<stop offset="1" style="stop-color:' + deep + '"/>' +
      '</linearGradient>' +
      '<radialGradient id="gl-' + uid + '" cx="50%" cy="50%" r="50%">' +
        '<stop offset="0" style="stop-color:' + light + ';stop-opacity:0.95"/>' +
        '<stop offset="1" style="stop-color:' + light + ';stop-opacity:0"/>' +
      '</radialGradient>' +
      '<radialGradient id="vig-' + uid + '" cx="50%" cy="46%" r="78%">' +
        '<stop offset="0.45" style="stop-color:var(--art-shade);stop-opacity:0"/>' +
        '<stop offset="1" style="stop-color:var(--art-shade);stop-opacity:0.55"/>' +
      '</radialGradient>' +
      '<filter id="gr-' + uid + '" x="0" y="0" width="100%" height="100%">' +
        '<feTurbulence type="fractalNoise" baseFrequency="0.82" numOctaves="2" stitchTiles="stitch"/>' +
        '<feColorMatrix type="saturate" values="0"/>' +
      '</filter>' +
      '<clipPath id="clip-' + uid + '"><rect x="0" y="0" width="400" height="152"/></clipPath>' +
    '</defs>';
  }

  function shapes(pattern, uid, seed, light) {
    var sh = 'url(#sh-' + uid + ')';
    var gl = 'url(#gl-' + uid + ')';
    var strokeStyle = 'style="stroke:' + light + '"';
    var s = seed % 4;
    switch (pattern) {
      case 0:
        return '' +
          '<path d="M92 300V172a108 108 0 0 1 216 0v128Z" fill="' + sh + '" opacity="0.92"/>' +
          '<circle cx="200" cy="146" r="42" fill="' + gl + '" opacity="0.85"/>' +
          '<path d="M200 34v266" ' + strokeStyle + ' stroke-opacity="0.22" stroke-width="1"/>' +
          '<ellipse cx="200" cy="298" rx="150" ry="18" style="fill:var(--art-shade)" opacity="0.35"/>';
      case 1:
        return '' +
          '<ellipse cx="238" cy="286" rx="122" ry="20" style="fill:var(--art-shade)" opacity="0.42"/>' +
          '<circle cx="238" cy="168" r="98" fill="' + sh + '"/>' +
          '<circle cx="204" cy="130" r="34" fill="' + gl + '" opacity="0.72"/>' +
          '<path d="M64 0v300" ' + strokeStyle + ' stroke-opacity="0.18" stroke-width="1"/>' +
          '<path d="M84 0v300" ' + strokeStyle + ' stroke-opacity="0.1" stroke-width="1"/>';
      case 2:
        return '' +
          '<path d="M0 208c66-38 118-28 180 4s126 42 220-8v96H0Z" fill="' + sh + '" opacity="0.9"/>' +
          '<path d="M0 154c80-32 140-10 200 22s118 26 200-24v64c-82 44-142 32-202 2s-118-38-198-8Z" fill="' + sh + '" opacity="0.5"/>' +
          '<circle cx="' + (300 + s * 8) + '" cy="78" r="50" fill="' + gl + '" opacity="0.7"/>' +
          '<path d="M0 246c90-24 150-6 210 16s120 22 190-8" ' + strokeStyle + ' stroke-opacity="0.28" fill="none" stroke-width="1"/>';
      case 3:
        return '' +
          '<rect x="0" y="176" width="400" height="124" fill="' + sh + '" opacity="0.88"/>' +
          '<circle cx="' + (274 + s * 6) + '" cy="176" r="58" fill="' + gl + '" opacity="0.8"/>' +
          '<path d="M0 176h400" ' + strokeStyle + ' stroke-opacity="0.55" stroke-width="1"/>' +
          '<path d="M0 238h400" style="stroke:var(--art-shade)" stroke-opacity="0.25" stroke-width="1"/>' +
          '<path d="M0 266h400" ' + strokeStyle + ' stroke-opacity="0.14" stroke-width="1"/>';
      case 4: {
        var lines = '';
        for (var i = 1; i < 10; i++) {
          lines += '<path d="M' + (i * 40) + ' 0v300" ' + strokeStyle + ' stroke-opacity="0.14" stroke-width="1"/>';
          lines += '<path d="M0 ' + (i * 30) + 'h400" ' + strokeStyle + ' stroke-opacity="0.1" stroke-width="1"/>';
        }
        return lines +
          '<rect x="' + (110 + s * 10) + '" y="64" width="176" height="176" fill="' + sh + '" opacity="0.92"/>' +
          '<circle cx="' + (198 + s * 10) + '" cy="152" r="28" fill="' + gl + '" opacity="0.8"/>' +
          '<rect x="110" y="64" width="176" height="176" fill="none" ' + strokeStyle + ' stroke-opacity="0.3"/>';
      }
      default:
        return '' +
          '<path d="M0 262h400" ' + strokeStyle + ' stroke-opacity="0.28" stroke-width="1"/>' +
          '<ellipse cx="200" cy="268" rx="128" ry="14" style="fill:var(--art-shade)" opacity="0.4"/>' +
          '<rect x="146" y="104" width="56" height="158" rx="28" fill="' + sh + '"/>' +
          '<circle cx="250" cy="200" r="58" fill="' + sh + '" opacity="0.92"/>' +
          '<circle cx="232" cy="180" r="18" fill="' + gl + '" opacity="0.7"/>' +
          '<path d="M174 104v158" ' + strokeStyle + ' stroke-opacity="0.35" stroke-width="1"/>';
    }
  }

  function artInner(asset, uid, seed) {
    var pattern = asset.art % 6;
    var pal = PALETTES[asset.art % PALETTES.length];
    var light = 'var(--art-' + pal + '-light)';
    return '<rect width="400" height="300" fill="url(#bg-' + uid + ')"/>' +
      shapes(pattern, uid, seed, light) +
      '<rect width="400" height="300" fill="url(#vig-' + uid + ')"/>';
  }

  function grain(uid) {
    return '<rect width="400" height="300" filter="url(#gr-' + uid + ')" opacity="0.13" style="mix-blend-mode:overlay"/>';
  }

  function openSvg() {
    return '<svg class="art" viewBox="0 0 400 300" preserveAspectRatio="xMidYMid slice" aria-hidden="true" focusable="false" xmlns="http://www.w3.org/2000/svg">';
  }

  // 导入的真实图片直接用 <img>，pid 等生成逻辑不再参与。
  function photo(asset) {
    return '<img class="art" src="' + asset.src + '" alt="" loading="lazy" decoding="async">';
  }

  // 服务端托管的真实图（提示词生图集 / Eagle / 上传）走 /api/thumb/<id>?frame=N。
  function remotePhoto(asset) {
    var frame = typeof asset.frame === 'number' ? asset.frame : 0;
    return '<img class="art" src="/api/thumb/' + encodeURIComponent(asset.id) + '?frame=' + frame + '" alt="" loading="lazy" decoding="async">';
  }

  function isRemote(asset) {
    if (asset.remote) return true;
    return !!(asset.origin && asset.origin.system && asset.origin.system !== 'seed');
  }

  function picture(asset) {
    // 没有封面（thumb='none'）的服务端素材要退回占位构图，否则 <img> 只会显示一张破图。
    if (isRemote(asset) && asset.thumb !== 'none') return remotePhoto(asset);
    if (asset.src) return photo(asset);
    return null;
  }

  function artSVG(asset, suffix) {
    var uid = uidFor(asset, suffix);
    var pal = PALETTES[asset.art % PALETTES.length];
    return openSvg() + defs(uid, pal, asset.art) + artInner(asset, uid, asset.art) + grain(uid) + '</svg>';
  }

  function articleSVG(asset, suffix) {
    var uid = uidFor(asset, suffix);
    var pal = PALETTES[asset.art % PALETTES.length];
    var pages = asset.pages || 4;
    return openSvg() + defs(uid, pal, asset.art) +
      '<rect width="400" height="300" style="fill:var(--paper)"/>' +
      '<g clip-path="url(#clip-' + uid + ')">' + artInner(asset, uid, asset.art) + '</g>' +
      '<rect y="152" width="400" height="1" style="fill:var(--paper-rule)"/>' +
      '<text x="26" y="180" font-family="ui-monospace, monospace" font-size="8" letter-spacing="1.6" style="fill:var(--paper-ink)" fill-opacity="0.55">图文 · ' + pages + ' 屏</text>' +
      '<rect x="26" y="196" width="248" height="12" rx="2" style="fill:var(--paper-ink)" fill-opacity="0.86"/>' +
      '<rect x="26" y="216" width="186" height="12" rx="2" style="fill:var(--paper-ink)" fill-opacity="0.86"/>' +
      '<rect x="26" y="246" width="344" height="5" rx="2" style="fill:var(--paper-ink)" fill-opacity="0.3"/>' +
      '<rect x="26" y="258" width="318" height="5" rx="2" style="fill:var(--paper-ink)" fill-opacity="0.3"/>' +
      '<rect x="26" y="270" width="262" height="5" rx="2" style="fill:var(--paper-ink)" fill-opacity="0.3"/>' +
      '<rect x="26" y="284" width="58" height="3" rx="1" style="fill:var(--paper-ink)" fill-opacity="0.2"/>' +
      '</svg>';
  }

  function docSVG(asset, suffix) {
    var uid = uidFor(asset, suffix);
    var pal = PALETTES[asset.art % PALETTES.length];
    var pages = asset.pages || 8;
    return openSvg() + defs(uid, pal, asset.art) +
      '<rect width="400" height="300" style="fill:var(--paper)"/>' +
      '<rect x="0" y="0" width="6" height="300" fill="url(#sh-' + uid + ')"/>' +
      '<text x="26" y="30" font-family="ui-monospace, monospace" font-size="7.5" letter-spacing="1.6" style="fill:var(--paper-ink)" fill-opacity="0.5">' + (asset.ext || 'PDF') + ' / 2026</text>' +
      '<text x="374" y="30" text-anchor="end" font-family="ui-monospace, monospace" font-size="7.5" letter-spacing="1" style="fill:var(--paper-ink)" fill-opacity="0.5">' + pages + ' P</text>' +
      '<rect x="26" y="40" width="348" height="1" style="fill:var(--paper-rule)"/>' +
      '<rect x="26" y="60" width="212" height="13" rx="2" style="fill:var(--paper-ink)" fill-opacity="0.85"/>' +
      '<rect x="26" y="80" width="132" height="8" rx="2" style="fill:var(--paper-ink)" fill-opacity="0.4"/>' +
      '<rect x="26" y="106" width="348" height="4" rx="2" style="fill:var(--paper-ink)" fill-opacity="0.26"/>' +
      '<rect x="26" y="118" width="330" height="4" rx="2" style="fill:var(--paper-ink)" fill-opacity="0.26"/>' +
      '<rect x="26" y="130" width="344" height="4" rx="2" style="fill:var(--paper-ink)" fill-opacity="0.26"/>' +
      '<rect x="26" y="152" width="160" height="46" rx="2" style="fill:var(--paper-rule)" fill-opacity="0.55"/>' +
      '<rect x="198" y="152" width="176" height="46" rx="2" style="fill:var(--paper-rule)" fill-opacity="0.4"/>' +
      '<rect x="26" y="216" width="348" height="4" rx="2" style="fill:var(--paper-ink)" fill-opacity="0.22"/>' +
      '<rect x="26" y="228" width="312" height="4" rx="2" style="fill:var(--paper-ink)" fill-opacity="0.22"/>' +
      '<rect x="26" y="240" width="338" height="4" rx="2" style="fill:var(--paper-ink)" fill-opacity="0.22"/>' +
      '<rect x="26" y="274" width="348" height="1" style="fill:var(--paper-rule)"/>' +
      '<text x="26" y="288" font-family="ui-monospace, monospace" font-size="7" letter-spacing="1.4" style="fill:var(--paper-ink)" fill-opacity="0.45">01 / ' + pages + '</text>' +
      '</svg>';
  }

  function artOnly(asset) {
    var pic = picture(asset);
    if (pic) return pic;
    if (asset.type === 'article') return articleSVG(asset, '-d');
    if (asset.type === 'doc') return docSVG(asset, '-d');
    return artSVG(asset, '-d');
  }

  function media(asset, opts) {
    opts = opts || {};
    var label = String(asset.ext || asset.type || 'FILE').toUpperCase();
    var pic = picture(asset);
    var svg = pic || (asset.type === 'article' ? articleSVG(asset, '') : asset.type === 'doc' ? docSVG(asset, '') : artSVG(asset, ''));
    var classes = 'media' + (asset.status === 'error' ? ' is-error' : '') + (opts.large ? ' media-lg' : '');
    var html = '<div class="' + classes + '">' + svg +
      '<span class="badge">' + label + '</span>';

    if (asset.status === 'error') {
      html += '<span class="status-chip"><span class="dot dot-danger"></span>预览失败</span>';
    } else if (asset.status === 'processing') {
      html += '<span class="status-chip"><span class="dot dot-warn"></span>转码中</span>';
    }

    if (asset.type === 'video') {
      html += '<span class="play"><i><svg viewBox="0 0 24 24" fill="currentColor"><path d="M8 5.5v13l11-6.5z"/></svg></i></span>';
      if (asset.status !== 'error' && asset.status !== 'processing') {
        html += '<span class="duration">' + (asset.duration || '00:00') + '</span>';
      }
    }

    var count = (asset.frames && asset.frames.length) || 1;
    if (count > 1) html += '<span class="frame-count">' + count + ' 张</span>';

    html += '</div>';
    return html;
  }

  function mini(asset) {
    var pic = picture(asset);
    if (pic) return pic;
    if (asset.type === 'article') return articleSVG(asset, '-m');
    if (asset.type === 'doc') return docSVG(asset, '-m');
    return artSVG(asset, '-m');
  }

  window.AtlasThumb = {
    media: media,
    art: artOnly,
    mini: mini,
    PALETTES: PALETTES
  };
})();
