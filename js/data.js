(function () {
  var TYPE_META = {
    all: { label: '全部', en: 'ALL' },
    image: { label: '图片', en: 'IMAGE' },
    article: { label: '图文', en: 'STORY' },
    doc: { label: '文档', en: 'DOC' },
    video: { label: '视频', en: 'VIDEO' }
  };

  var COLLECTIONS = [
    { name: '品牌视觉', dot: 'dot-warn' },
    { name: '产品摄影', dot: 'dot-steel' },
    { name: '社媒模板', dot: 'dot-ok' },
    { name: '访谈记录', dot: 'dot-danger' },
    { name: '长文配图', dot: 'dot-sand' },
    { name: '动效素材', dot: 'dot-ink' },
    { name: 'AI 生图参考', dot: 'dot-ok' }
  ];

  // 缩略图配色环：与 thumb.js 的构图种子、CSS 的 --art-*-deep/light 共用同一套索引。
  // 注意这是"生成色系"，不是对图片真实采样得到的主色。
  var PALETTES = ['amber', 'steel', 'sage', 'clay', 'sand', 'ink', 'teal', 'plum'];

  var COLOR_LABELS = {
    amber: '琥珀', steel: '钢蓝', sage: '苔绿', clay: '陶土',
    sand: '沙褐', ink: '墨灰', teal: '青瓷', plum: '梅紫'
  };

  function colorOf(asset) {
    if (!asset) return null;
    // 真实素材的色系由缩略图采样得到（colour）；没有就是没有，不编一个。
    if (asset.colour) return asset.colour;
    var real = asset.src || asset.remote || (asset.origin && asset.origin.system && asset.origin.system !== 'seed');
    if (real) return null;
    var n = typeof asset.art === 'number' ? asset.art : 0;
    return PALETTES[n % PALETTES.length];
  }

  function colorLabel(key) {
    return COLOR_LABELS[key] || key;
  }

  // 多图素材：没有 frames 时视为单帧素材，art 即唯一一帧。
  function framesOf(asset) {
    if (asset && asset.frames && asset.frames.length) return asset.frames.slice();
    return [asset && typeof asset.art === 'number' ? asset.art : 0];
  }

  function frameCount(asset) {
    return framesOf(asset).length;
  }

  var ASSETS = (window.AtlasImportedPrompts || []).concat([
    {
      id: 'AW-0184', title: '晨雾山谷 · 品牌主视觉', type: 'image', collection: '品牌视觉',
      tags: ['品牌', '自然', '横版'], ext: 'JPG', dims: '4096 × 2731', bytes: 8600000,
      createdAt: '2026-11-18T10:20:00', updatedAt: '2026-11-24T18:20:00', lastUsed: '2026-11-24T19:02:00',
      author: '林未', uses: 12, favorite: true, status: 'ready', art: 0, frames: [0, 5, 11], version: 'v4',
      desc: '为秋季品牌更新拍摄的主视觉，晨雾漫过山脊，画面右侧预留了 30% 的标题安全区。授权范围覆盖官网、社媒与线下物料。',
      source: '2026 秋季品牌拍摄 · 第 3 场'
    },
    {
      id: 'AW-0181', title: '产品静物 · 琥珀玻璃杯', type: 'image', collection: '产品摄影',
      tags: ['产品', '静物', '暖光'], ext: 'TIFF', dims: '6000 × 4000', bytes: 24100000,
      createdAt: '2026-11-17T14:05:00', updatedAt: '2026-11-23T11:36:00', lastUsed: '2026-11-24T09:12:00',
      author: '周也', uses: 8, favorite: false, status: 'ready', art: 1, frames: [1, 7, 11, 15, 20], version: 'v2',
      desc: '棚拍静物，单侧硬光加反光板，保留玻璃杯边缘的高光与琥珀色透光。含未裁切原图与三张备用机位。',
      source: '棚拍 · A 棚单侧硬光'
    },
    {
      id: 'AW-0179', title: '产品静物 · 亚麻布与陶杯', type: 'image', collection: '产品摄影',
      tags: ['产品', '静物', '材质'], ext: 'JPG', dims: '5472 × 3648', bytes: 11200000,
      createdAt: '2026-11-16T09:40:00', updatedAt: '2026-11-22T16:18:00', lastUsed: '2026-11-23T15:40:00',
      author: '周也', uses: 5, favorite: false, status: 'ready', art: 7, version: 'v1',
      desc: '亚麻褶皱与粗陶杯的组合，用于生活方式系列的封面候选。自然侧光，色温 5200K。'
    },
    {
      id: 'AW-0176', title: '城市夜景 · 高架车流', type: 'image', collection: '长文配图',
      tags: ['城市', '夜景', '长曝光'], ext: 'JPG', dims: '3840 × 2560', bytes: 6200000,
      createdAt: '2026-11-14T21:10:00', updatedAt: '2026-11-22T08:52:00', lastUsed: '2026-11-22T10:20:00',
      author: '林未', uses: 6, favorite: false, status: 'ready', art: 3, version: 'v2',
      desc: '8 秒长曝光拍摄的高架车流，用于《城市漫游》栏目头图。画面下三分之一是深色区域，适合叠加标题。',
      source: 'https://atlas.studio/shoots/city-night-08'
    },
    {
      id: 'AW-0174', title: '产品细节 · 金属拉丝', type: 'image', collection: '产品摄影',
      tags: ['产品', '细节', '材质'], ext: 'JPG', dims: '4000 × 4000', bytes: 7300000,
      createdAt: '2026-11-13T13:22:00', updatedAt: '2026-11-21T17:04:00', lastUsed: '2026-11-21T18:00:00',
      author: '周也', uses: 3, favorite: false, status: 'ready', art: 9, frames: [9, 2, 14], version: 'v1',
      desc: '金属外壳拉丝纹理的微距特写，可用于产品页的分区背景。建议搭配 40% 暗色蒙版使用。'
    },
    {
      id: 'AW-0170', title: '窗边阅读 · 人物侧影', type: 'image', collection: '长文配图',
      tags: ['人物', '生活', '自然光'], ext: 'JPG', dims: '3200 × 4000', bytes: 7400000,
      createdAt: '2026-11-12T10:15:00', updatedAt: '2026-11-20T15:30:00', lastUsed: '2026-11-20T16:10:00',
      author: '林未', uses: 4, favorite: true, status: 'ready', art: 5, version: 'v3',
      desc: '竖版人物侧影，窗光从右后方进入，面部保留细节。已取得肖像授权，授权文件见「素材授权清单」。'
    },
    {
      id: 'AW-0168', title: '手工纸纹理 · 扫描件', type: 'image', collection: '品牌视觉',
      tags: ['纹理', '纸张', '背景'], ext: 'PNG', dims: '5000 × 5000', bytes: 18300000,
      createdAt: '2026-11-11T08:30:00', updatedAt: '2026-11-19T12:00:00', lastUsed: '2026-11-19T14:20:00',
      author: '林未', uses: 9, favorite: false, status: 'ready', art: 2, version: 'v2',
      desc: '手工纸 600dpi 扫描，边缘保留了毛边与纤维。用作品牌物料的底纹，可无缝平铺。'
    },
    {
      id: 'AW-0162', title: '写作台俯拍 · 桌面场景', type: 'image', collection: '社媒模板',
      tags: ['桌面', '俯拍', '模板'], ext: 'JPG', dims: '4480 × 2987', bytes: 9100000,
      createdAt: '2026-11-10T16:45:00', updatedAt: '2026-11-17T09:28:00', lastUsed: '2026-11-18T11:00:00',
      author: '周也', uses: 7, favorite: false, status: 'ready', art: 4, frames: [4, 10, 15, 20], version: 'v1',
      desc: '俯拍桌面场景，中间留出 60% 的空白用于叠加文字或长图封面。已去除品牌露出。'
    },
    {
      id: 'AW-0159', title: '雨夜街灯 · 空镜', type: 'image', collection: '动效素材',
      tags: ['城市', '雨', '空镜'], ext: 'JPG', dims: '4096 × 2160', bytes: 5800000,
      createdAt: '2026-11-09T22:10:00', updatedAt: '2026-11-15T19:44:00', lastUsed: '2026-11-16T10:30:00',
      author: '林未', uses: 2, favorite: false, status: 'ready', art: 11, version: 'v1',
      desc: '雨夜街灯空镜，16:9，作为视频转场的静态底图。可配合「雨夜街道」视频素材使用。'
    },
    {
      id: 'AW-0155', title: '海边黄昏 · 分镜参考', type: 'image', collection: '长文配图',
      tags: ['自然', '海', '黄昏'], ext: 'JPG', dims: '5472 × 3648', bytes: 11200000,
      createdAt: '2026-11-08T18:05:00', updatedAt: '2026-11-12T07:50:00', lastUsed: '2026-11-12T09:00:00',
      author: '周也', uses: 2, favorite: false, status: 'ready', art: 15, version: 'v1',
      desc: '黄昏海面，低饱和处理，用作分镜的色调参考。附有拍摄地的潮汐时间备注。'
    },
    {
      id: 'AW-0151', title: '长图 · 内容创作的 12 个提示词', type: 'article', collection: '社媒模板',
      tags: ['长图', '提示词', '模板'], ext: 'PNG', dims: '1080 × 4280', bytes: 3400000,
      createdAt: '2026-11-21T20:12:00', updatedAt: '2026-11-24T09:41:00', lastUsed: '2026-11-24T09:45:00',
      author: '林未', uses: 14, favorite: true, status: 'ready', art: 6, version: 'v5', pages: 6,
      desc: '六屏长图，把 12 条写作提示词按「选题 / 结构 / 修改」分成三组。每屏保留 12px 安全边距，已适配小红书 3:4 裁切。',
      source: 'Figma · 社媒模板 / 长图 v5'
    },
    {
      id: 'AW-0147', title: '图文 · 秋季选题清单', type: 'article', collection: '社媒模板',
      tags: ['选题', '小红书', '清单'], ext: 'PNG', dims: '1080 × 2640', bytes: 2100000,
      createdAt: '2026-11-19T11:30:00', updatedAt: '2026-11-21T14:20:00', lastUsed: '2026-11-21T15:00:00',
      author: '林未', uses: 6, favorite: false, status: 'ready', art: 12, version: 'v2', pages: 4,
      desc: '四屏图文，列出 18 个秋季选题方向，附每个方向的参考标题与关键词。'
    },
    {
      id: 'AW-0143', title: '播客第 07 期 · Shownotes 长图', type: 'article', collection: '访谈记录',
      tags: ['播客', 'shownotes'], ext: 'PNG', dims: '1080 × 3600', bytes: 2800000,
      createdAt: '2026-11-17T18:40:00', updatedAt: '2026-11-19T10:05:00', lastUsed: '2026-11-19T12:30:00',
      author: '林未', uses: 4, favorite: false, status: 'ready', art: 14, version: 'v3', pages: 5,
      desc: '播客第 07 期 shownotes 长图，包含时间轴、嘉宾介绍与提到的三本书。'
    },
    {
      id: 'AW-0138', title: '产品发布倒计时 · 三天海报', type: 'article', collection: '品牌视觉',
      tags: ['海报', '发布', '倒计时'], ext: 'PNG', dims: '1242 × 1660', bytes: 1600000,
      createdAt: '2026-11-15T09:20:00', updatedAt: '2026-11-16T16:48:00', lastUsed: '2026-11-17T08:30:00',
      author: '周也', uses: 3, favorite: false, status: 'ready', art: 1, version: 'v1', pages: 3,
      desc: '三天倒计时海报组，分别对应 D-3 / D-2 / D-1，统一使用品牌琥珀色与衬线标题。'
    },
    {
      id: 'AW-0131', title: '品牌语气指南 v2.1', type: 'doc', collection: '品牌视觉',
      tags: ['品牌', '规范', '文档'], ext: 'PDF', dims: 'A4 · 24 页', bytes: 4800000,
      createdAt: '2026-11-06T10:00:00', updatedAt: '2026-11-23T17:12:00', lastUsed: '2026-11-24T10:00:00',
      author: '林未', uses: 18, favorite: true, status: 'ready', art: 2, version: 'v2.1', pages: 24,
      desc: '品牌语气与写作规范：称谓、句式、禁用词、示例改写。第 3 章包含给外部写作者的 12 条硬约束。',
      source: 'https://atlas.studio/docs/brand-voice-2-1'
    },
    {
      id: 'AW-0127', title: '2026 内容日历', type: 'doc', collection: '品牌视觉',
      tags: ['排期', '表格'], ext: 'XLSX', dims: '12 个月', bytes: 1200000,
      createdAt: '2026-10-28T09:30:00', updatedAt: '2026-11-22T11:26:00', lastUsed: '2026-11-23T09:15:00',
      author: '林未', uses: 22, favorite: false, status: 'ready', art: 4, version: 'v6', pages: 12,
      desc: '全年内容排期表，按周拆到选题、渠道、负责人与状态。每月一页，含复盘字段。',
      source: 'https://atlas.studio/sheets/2026-content-calendar'
    },
    {
      id: 'AW-0120', title: '访谈纪要 · 独立创作者 A', type: 'doc', collection: '访谈记录',
      tags: ['访谈', '纪要'], ext: 'DOCX', dims: 'A4 · 8 页', bytes: 860000,
      createdAt: '2026-11-12T15:00:00', updatedAt: '2026-11-20T20:18:00', lastUsed: '2026-11-21T10:40:00',
      author: '林未', uses: 5, favorite: false, status: 'ready', art: 5, version: 'v1', pages: 8,
      desc: '90 分钟访谈的整理稿，按「起步 / 选题 / 商业化 / 复盘」四段归档，保留了口述原句。'
    },
    {
      id: 'AW-0114', title: '素材授权清单', type: 'doc', collection: '品牌视觉',
      tags: ['授权', '合规'], ext: 'PDF', dims: 'A4 · 6 页', bytes: 1900000,
      createdAt: '2026-11-04T11:10:00', updatedAt: '2026-11-18T09:44:00', lastUsed: '2026-11-18T10:20:00',
      author: '周也', uses: 4, favorite: false, status: 'ready', art: 0, version: 'v3', pages: 6,
      desc: '全部人物与场地素材的授权记录，含肖像授权编号、有效期与使用范围。对外发布前需核对。',
      source: '法务归档 · 授权编号 LIC-2026-041'
    },
    {
      id: 'AW-0109', title: '栏目策划案 · 城市漫游', type: 'doc', collection: '访谈记录',
      tags: ['策划', '栏目'], ext: 'DOCX', dims: 'A4 · 11 页', bytes: 1100000,
      createdAt: '2026-10-30T14:20:00', updatedAt: '2026-11-14T16:30:00', lastUsed: '2026-11-15T09:00:00',
      author: '林未', uses: 7, favorite: false, status: 'ready', art: 3, version: 'v2', pages: 11,
      desc: '《城市漫游》栏目策划案：12 期选题、拍摄清单、配图风格与发布节奏。第 4 页是素材需求表。'
    },
    {
      id: 'AW-0104', title: '片头 · 5 秒品牌动效', type: 'video', collection: '动效素材',
      tags: ['片头', '动效', '品牌'], ext: 'MP4', dims: '3840 × 2160', bytes: 42600000,
      createdAt: '2026-11-20T13:30:00', updatedAt: '2026-11-24T08:15:00', lastUsed: '2026-11-24T08:20:00',
      author: '周也', uses: 11, favorite: true, status: 'ready', art: 6, version: 'v4', duration: '00:05',
      desc: '5 秒品牌片头，琥珀色光带扫过字标，结尾留 12 帧静止画面方便叠加下一段。含 4K 与 1080p 两个版本。',
      source: 'After Effects · 品牌片头 v4'
    },
    {
      id: 'AW-0098', title: '访谈花絮 · 剪辑版', type: 'video', collection: '访谈记录',
      tags: ['访谈', '花絮'], ext: 'MP4', dims: '1920 × 1080', bytes: 186000000,
      createdAt: '2026-11-18T19:00:00', updatedAt: '2026-11-21T22:40:00', lastUsed: '2026-11-22T09:30:00',
      author: '林未', uses: 6, favorite: false, status: 'ready', art: 13, version: 'v2', duration: '02:48',
      desc: '访谈花絮剪辑版，保留了三次笑场与一次停顿。用于社媒预热，已配好中文字幕轨。'
    },
    {
      id: 'AW-0091', title: '产品演示 · 录屏', type: 'video', collection: '动效素材',
      tags: ['演示', '录屏', '产品'], ext: 'MOV', dims: '2560 × 1440', bytes: 224000000,
      createdAt: '2026-11-25T09:30:00', updatedAt: '2026-11-25T09:30:00', lastUsed: '2026-11-25T09:31:00',
      author: '周也', uses: 0, favorite: false, status: 'processing', art: 10, version: 'v1', duration: '04:12',
      desc: '产品演示录屏，正在转码并生成预览与字幕。完成后会出现在「最近使用」中。'
    },
    {
      id: 'AW-0087', title: '竖版短视频 · 书桌一角', type: 'video', collection: '社媒模板',
      tags: ['竖版', '短视频', '生活'], ext: 'MP4', dims: '1080 × 1920', bytes: 28400000,
      createdAt: '2026-11-13T17:20:00', updatedAt: '2026-11-18T12:10:00', lastUsed: '2026-11-19T20:00:00',
      author: '林未', uses: 9, favorite: false, status: 'ready', art: 8, version: 'v3', duration: '00:32',
      desc: '竖版 32 秒短视频，书桌整理过程，留了 3 个文字贴纸位。已适配抖音与视频号。'
    },
    {
      id: 'AW-0082', title: '空镜 · 雨夜街道', type: 'video', collection: '动效素材',
      tags: ['空镜', '雨', '城市'], ext: 'MP4', dims: '1920 × 1080', bytes: 64200000,
      createdAt: '2026-11-10T21:40:00', updatedAt: '2026-11-17T23:02:00', lastUsed: '2026-11-18T08:10:00',
      author: '林未', uses: 2, favorite: false, status: 'error', art: 9, version: 'v1', duration: '00:18',
      desc: '雨夜街道空镜，上传后预览生成失败，原始文件仍完整。可以重新生成缩略图或下载原片。'
    }
  ]);

  function formatBytes(bytes) {
    if (bytes >= 1000000000) return (bytes / 1000000000).toFixed(1) + ' GB';
    if (bytes >= 1000000) return (bytes / 1000000).toFixed(1) + ' MB';
    if (bytes >= 1000) return Math.round(bytes / 1000) + ' KB';
    return bytes + ' B';
  }

  function parseDate(iso) {
    var parts = iso.split('T');
    var d = parts[0].split('-').map(Number);
    var t = (parts[1] || '00:00:00').split(':').map(Number);
    return new Date(d[0], d[1] - 1, d[2], t[0] || 0, t[1] || 0, t[2] || 0);
  }

  function pad(n) { return n < 10 ? '0' + n : '' + n; }

  function timeAgo(iso) {
    var then = parseDate(iso);
    var diff = Date.now() - then.getTime();
    if (diff < 0) diff = 0;
    var min = Math.floor(diff / 60000);
    if (min < 1) return '刚刚';
    if (min < 60) return min + ' 分钟前';
    var hrs = Math.floor(min / 60);
    if (hrs < 24) return hrs + ' 小时前';
    var days = Math.floor(hrs / 24);
    if (days < 8) return days + ' 天前';
    return (then.getMonth() + 1) + ' 月 ' + then.getDate() + ' 日';
  }

  function fullDate(iso) {
    var d = parseDate(iso);
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes());
  }

  function byId(id) {
    for (var i = 0; i < ASSETS.length; i++) {
      if (ASSETS[i].id === id) return ASSETS[i];
    }
    return null;
  }

  function countByType(type) {
    if (type === 'all') return ASSETS.length;
    return ASSETS.filter(function (a) { return a.type === type; }).length;
  }

  function collectionCount(name) {
    return ASSETS.filter(function (a) { return a.collection === name; }).length;
  }

  function totalBytes() {
    return ASSETS.reduce(function (sum, a) { return sum + a.bytes; }, 0);
  }

  var FAV_KEY = 'atlas:favorites';

  function loadFavorites() {
    try {
      var raw = localStorage.getItem(FAV_KEY);
      if (raw) return JSON.parse(raw);
    } catch (e) {}
    var seed = {};
    ASSETS.forEach(function (a) { if (a.favorite) seed[a.id] = true; });
    return seed;
  }

  function saveFavorites(map) {
    try { localStorage.setItem(FAV_KEY, JSON.stringify(map)); } catch (e) {}
  }

  function isFavorite(id) {
    var map = loadFavorites();
    return !!map[id];
  }

  window.AtlasData = {
    TYPE_META: TYPE_META,
    COLLECTIONS: COLLECTIONS,
    ASSETS: ASSETS,
    PALETTES: PALETTES,
    COLOR_LABELS: COLOR_LABELS,
    colorOf: colorOf,
    colorLabel: colorLabel,
    framesOf: framesOf,
    frameCount: frameCount,
    formatBytes: formatBytes,
    timeAgo: timeAgo,
    fullDate: fullDate,
    byId: byId,
    countByType: countByType,
    collectionCount: collectionCount,
    totalBytes: totalBytes,
    loadFavorites: loadFavorites,
    saveFavorites: saveFavorites,
    isFavorite: isFavorite
  };
})();
