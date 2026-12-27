// HTTP 层：只依赖 node 内置模块。所有写操作都经过 db.mjs，UI 不直接读文件/表。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import {
  getAsset, listAssets, listTrash, insertAsset, writeAsset, trashAsset, restoreAsset,
  purgeAsset, maxAssetNumber, collectionSummary, counts, publicAsset, HUMAN_FIELDS, metaGet, metaSet, localIso,
  createCollection, renameCollection, deleteCollection, reorderCollections, validateCollectionName,
  collectionExists, ensureCollection, collectionSkill, setCollectionSkill, transaction
} from './db.mjs';
// 一素材一目录：文件是权威，索引是下游（ADR 0028）。
import {
  itemDir, itemRelDir, trashDirPath, stage, commit, abort, moveToTrash, restoreFromTrash, removeFromTrash,
  META_FILE, TEXT_FILES, writeMetaIn, writeTextsIn, withFileRollback, nextId as nextAssetId, writeLibraryMeta
} from './assetdir.mjs';
import { typeFromExt } from './mediatype.mjs';
import { scanEagle } from './scan.mjs';
import { reindexLibrary } from './reindex.mjs';
import { thumbFile, purgeThumbs, originalFile } from './thumbs.mjs';
import { createPools } from './pools.mjs';
import { listSkills, findSkill, SKILL_KINDS } from './skills.mjs';
import { decomposePrompt, buildDecomposeSystem, PROMPT_LIMIT } from './decompose.mjs';
import { LLM_PRESETS } from './llm-presets.mjs';
import { pickProvider, tidyBody, systemPromptFor } from './tidy.mjs';
import {
  listWatchTargets, getWatchTarget, addWatchTarget, updateWatchTarget, removeWatchTarget, markWatchRun, watchStats,
  watchSourceIds, uploaderStats
} from './db.mjs';
import { parseSpaceInput, spaceUrlOf, runWatchTarget, KINDS, BOARD } from './watch.mjs';
import { loadAlbums } from '../tools/favorites/sync.mjs';
import { resolvePlatform } from '../tools/favorites/platforms/index.mjs';
import { fetchVideoOwner } from '../tools/favorites/platforms/bilibili.mjs';
import { loadCookieHeader } from '../tools/favorites/cookies.mjs';

const MIME = {
  '.webp': 'image/webp', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.gif': 'image/gif', '.svg': 'image/svg+xml', '.avif': 'image/avif', '.mp4': 'video/mp4',
  '.mov': 'video/quicktime', '.webm': 'video/webm', '.pdf': 'application/pdf'
};

const now = () => localIso();

function sendJson(req, res, body, status = 200) {
  const raw = Buffer.from(JSON.stringify(body));
  const etag = '"' + crypto.createHash('sha1').update(raw).digest('base64url').slice(0, 20) + '"';
  if (req.headers['if-none-match'] === etag) {
    res.writeHead(304, { ETag: etag, 'Cache-Control': 'no-cache' });
    return res.end();
  }
  const acceptsGzip = String(req.headers['accept-encoding'] || '').includes('gzip');
  const useGzip = acceptsGzip && raw.length > 1024;
  const payload = useGzip ? zlib.gzipSync(raw) : raw;
  const headers = {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': payload.length,
    ETag: etag,
    'Cache-Control': 'no-cache',
    Vary: 'Accept-Encoding'
  };
  if (useGzip) headers['Content-Encoding'] = 'gzip';
  res.writeHead(status, headers);
  res.end(payload);
}

function sendFile(req, res, file, { download = false, originalName } = {}) {
  let stat;
  try { stat = fs.statSync(file); } catch { return sendJson(req, res, { error: '文件不存在' }, 404); }
  const size = stat.size;
  const type = MIME[path.extname(file).toLowerCase()] || 'application/octet-stream';
  const etag = '"' + crypto.createHash('sha1').update(file + size + stat.mtimeMs).digest('base64url').slice(0, 20) + '"';
  const headers = {
    'Content-Type': type,
    'Accept-Ranges': 'bytes',
    ETag: etag,
    'Cache-Control': 'no-cache'
  };
  if (download) {
    const name = path.basename(originalName || file);
    headers['Content-Disposition'] = 'attachment; filename="' + encodeURIComponent(name) + '"';
  }

  if (!download && req.headers['if-none-match'] === etag) {
    res.writeHead(304, { ETag: etag, 'Cache-Control': 'no-cache' });
    return res.end();
  }

  const range = req.headers.range;
  if (range && !download) {
    const m = /^bytes=(\d*)-(\d*)$/.exec(range);
    if (m) {
      const start = m[1] ? Number(m[1]) : 0;
      const end = m[2] ? Number(m[2]) : size - 1;
      if (start >= size || end >= size || start > end) {
        res.writeHead(416, { 'Content-Range': 'bytes */' + size });
        return res.end();
      }
      res.writeHead(206, { ...headers, 'Content-Range': `bytes ${start}-${end}/${size}`, 'Content-Length': end - start + 1 });
      fs.createReadStream(file, { start, end }).pipe(res);
      return;
    }
  }
  res.writeHead(200, { ...headers, 'Content-Length': size });
  fs.createReadStream(file).pipe(res);
}

function readBody(req, limit = 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) { reject(new Error('请求体过大')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch { resolve({}); }
    });
    req.on('error', reject);
  });
}

/** 八项库卫生指标（管理架构第 9 节），只读。 */
function statsOf(db) {
  const live = listAssets(db);
  const total = live.length;
  let unfiled = 0, untagged = 0, sourceUnknown = 0, longName = 0;
  const byCollection = new Map();
  const dupKey = new Map();
  for (const a of live) {
    if (!a.collection) unfiled += 1;
    if (!a.tags || !a.tags.length) untagged += 1;
    if (!a.source || a.source === '来源不明') sourceUnknown += 1;
    if ((a.title || '').length > 40) longName += 1;
    if (a.collection) byCollection.set(a.collection, (byCollection.get(a.collection) || 0) + 1);
    const key = a.title + '|' + a.bytes;
    dupKey.set(key, (dupKey.get(key) || 0) + 1);
  }
  let emptyCollections = 0;
  for (const c of collectionSummary(db)) if (!c.count) emptyCollections += 1;
  const duplicates = [...dupKey.values()].filter((n) => n > 1).reduce((s, n) => s + n, 0);
  const maxCollection = byCollection.size ? Math.max(...byCollection.values()) : 0;
  return {
    total,
    unfiled, untagged, sourceUnknown,
    longName, duplicates, emptyCollections,
    maxCollectionShare: total ? Number((maxCollection / total).toFixed(3)) : 0,
    multiCollection: 0
  };
}

const RESERVED_UPLOAD_NAMES = new Set([META_FILE, ...Object.values(TEXT_FILES)]);

function safeName(name) {
  const base = path.basename(String(name || 'upload')).replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_');
  return base.slice(-120).replace(/[. ]+$/, '') || 'upload';
}

/** 原图在哪里：Eagle/上传/生图集看 origin，种子素材看项目内的 src。找不到就是没有。 */
function resolveOriginal(asset, root, frame = 0) {
  const file = originalFile(asset, root, frame);
  return file && fs.existsSync(file) ? file : null;
}

/** 列表载荷不放正文与提示词（生图集 1390 万字 + 直 1,596 份转录），点开时再用 /api/assets/:id 取。 */
function briefAsset(asset) {
  const out = publicAsset(asset);
  if (!out) return out;
  delete out.prompt;
  delete out.promptDecomposed;
  delete out.body;
  delete out.bodyClean;
  const origin = out.origin || {};
  delete out.origin;
  out.remote = !!(origin.system && origin.system !== 'seed');
  return out;
}

/* ── LLM 提供商设置：存 meta 表 JSON，接口只返回打码视图 ──────────── */
const LLM_SETTINGS_KEY = 'llm_providers';

function readLlmProviders(db) {
  const raw = metaGet(db, LLM_SETTINGS_KEY);
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed.providers) ? parsed.providers : [];
  } catch {
    return [];
  }
}

/** 明文 key 永远不出服务端：只回“有没有”和末四位。 */
function publicLlmProvider(p) {
  return {
    id: p.id,
    name: p.name,
    base_url: p.base_url,
    model: p.model,
    supports_vision: !!p.supports_vision,
    is_default: !!p.is_default,
    has_key: !!p.api_key,
    key_hint: p.api_key ? String(p.api_key).slice(-4) : '',
    api: p.api || 'openai-completions',
    chat_path: p.chat_path || '',
    models_url: p.models_url || '',
    updated_at: p.updated_at || ''
  };
}

/** 合并写入：没带 api_key 的沿用同 id 旧 key；只允许一个默认。 */
function normalizeLlmProviders(list, existing) {
  const byId = new Map(existing.map((p) => [p.id, p]));
  const out = [];
  const seen = new Set();
  for (const raw of Array.isArray(list) ? list : []) {
    if (!raw || typeof raw !== 'object') continue;
    const name = String(raw.name || '').trim();
    if (!name) continue;
    const id = String(raw.id || crypto.randomUUID());
    if (seen.has(id)) continue;
    seen.add(id);
    const prev = byId.get(id) || {};
    const key = typeof raw.api_key === 'string' && raw.api_key.trim() ? raw.api_key.trim() : (prev.api_key || '');
    out.push({
      id,
      name: name.slice(0, 60),
      base_url: String(raw.base_url || '').trim().slice(0, 300),
      api_key: key,
      model: String(raw.model || '').trim().slice(0, 80),
      api: String(raw.api || 'openai-completions').trim().slice(0, 40),
      chat_path: String(raw.chat_path || '').trim().slice(0, 120),
      models_url: String(raw.models_url || '').trim().slice(0, 300),
      supports_vision: !!raw.supports_vision,
      is_default: !!raw.is_default,
      updated_at: now()
    });
  }
  let def = out.findIndex((p) => p.is_default);
  if (def < 0 && out.length) def = 0;
  out.forEach((p, i) => { p.is_default = i === def; });
  return out;
}

export function createApi({ db, root, libraryDir, privateDir, eagleDir, poolsDir, skillsDir, plugins }) {
  // 各平台的登录态文件：B站、小红书各一份，互不相干。放机器私有目录，不进同步盘。
  const privateRoot = privateDir || path.join(root, '.local');
  const biliCookieFile = () => path.join(privateRoot, 'bili-cookies.txt');
  const xhsCookieFile = () => path.join(privateRoot, 'xhs-cookies.txt');
  const pools = createPools({ dir: poolsDir || path.join(root, 'pools') });
  // 技能目录：每次请求现读，改完 markdown 立刻生效（见 server/skills.mjs）。
  const skillDir = skillsDir || path.join(root, 'skill');
  let bootstrapCache = null;  // 首屏载荷 20MB 级：JSON.stringify 与 gzip 各做一次就缓存住，否则每个请求都阻塞事件循环好几秒。
  let bootstrapEncoded = null;
  const touch = () => { bootstrapCache = null; bootstrapEncoded = null; };

  /* ── 素材目录：人工字段与长文本落进 items/<id>/，索引跟着索引（ADR 0028） ───── */

  // 长文本走单独文件，其余人工字段落 metadata.json。
  const TEXT_KEYS = ['desc', 'body', 'bodyClean', 'prompt', 'promptDecomposed'];
  // metadata.json 里放什么：权威字段只放人能改的和来源信息，派生值（bytes/dims/thumb/colour）不写。
  const FILE_META_KEYS = [
    'id', 'title', 'type', 'collection', 'tags', 'ext', 'width', 'height', 'source', 'rating',
    'favorite', 'author', 'publishedAt', 'status', 'version', 'pages', 'duration', 'credit',
    'license', 'frames', 'origin', 'importBatch', 'shotAt', 'createdAt', 'updatedAt'
  ];
  const fileMetaOf = (asset) => Object.fromEntries(
    FILE_META_KEYS.filter((key) => asset[key] !== undefined).map((key) => [key, asset[key]])
  );

  /** 先写权威文件，再提交索引。旧布局没有素材目录，迁移前只写索引。 */
  function editAsset(id, patch, humanFields = []) {
    const asset = getAsset(db, id);
    if (!asset || asset.deletedAt) throw new Error('素材不存在或已移入回收站');
    return withFileRollback((write) => {
      const dir = itemDir(libraryDir, id);
      if (fs.statSync(dir, { throwIfNoEntry: false })) {
        const metaPatch = {};
        const texts = {};
        for (const [key, value] of Object.entries(patch)) {
          if (TEXT_KEYS.includes(key)) texts[key] = value;
          else metaPatch[key] = value;
        }
        writeMetaIn(dir, metaPatch, write);
        writeTextsIn(dir, texts, write);
      }
      return transaction(db, () => {
        const updated = writeAsset(db, id, patch, { humanFields });
        if (!updated) throw new Error('素材索引不存在');
        return updated;
      });
    });
  }

  /** 集合树是库的一部分：改完索引同时写穿库根 metadata.json，换台机器打开还在。 */
  function syncCollections(write) {
    writeLibraryMeta(libraryDir, {
      collections: collectionSummary(db).map(({ name, sort, tidySkill, decomposeSkill }) => ({ name, sort, tidySkill, decomposeSkill }))
    }, write);
  }

  function renameCollectionAndFiles(current, name) {
    const members = db.prepare('SELECT id, deletedAt FROM assets WHERE collection = ? ORDER BY id').all(current);
    withFileRollback((write) => {
      for (const { id, deletedAt } of members) {
        const dir = deletedAt ? trashDirPath(libraryDir, id) : itemDir(libraryDir, id);
        if (fs.statSync(dir, { throwIfNoEntry: false })) writeMetaIn(dir, { collection: name }, write);
      }
      if (!renameCollection(db, current, name, () => syncCollections(write))) {
        throw new Error('集合不存在');
      }
    });
  }

  function sendBootstrap(req, res) {
    if (!bootstrapCache) bootstrapCache = buildBootstrap();
    if (!bootstrapEncoded) {
      const raw = Buffer.from(JSON.stringify(bootstrapCache));
      bootstrapEncoded = {
        etag: '"' + crypto.createHash('sha1').update(raw).digest('base64url').slice(0, 20) + '"',
        raw,
        gzip: zlib.gzipSync(raw)
      };
    }
    const enc = bootstrapEncoded;
    if (req.headers['if-none-match'] === enc.etag) {
      res.writeHead(304, { ETag: enc.etag, 'Cache-Control': 'no-cache' });
      return res.end();
    }
    const wantsGzip = String(req.headers['accept-encoding'] || '').includes('gzip');
    const payload = wantsGzip ? enc.gzip : enc.raw;
    const headers = {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Length': payload.length,
      ETag: enc.etag,
      'Cache-Control': 'no-cache',
      Vary: 'Accept-Encoding'
    };
    if (wantsGzip) headers['Content-Encoding'] = 'gzip';
    res.writeHead(200, headers);
    res.end(payload);
  }

  function buildBootstrap() {
    return {
      schemaVersion: Number(metaGet(db, 'schemaVersion') || 1),
      generatedAt: now(),
      lastScanAt: metaGet(db, 'lastScanAt'),
      collections: collectionSummary(db),
      stats: statsOf(db),
      assets: listAssets(db).map(briefAsset),
      trash: listTrash(db).map(briefAsset)
    };
  }

  async function uploadAsset(req, res, url) {
    const name = safeName(url.searchParams.get('name'));
    // 保留扩展名供预览使用，避免原件和素材目录的元数据、长文本或缩略图重名。
    const lower = name.toLowerCase();
    const reserved = RESERVED_UPLOAD_NAMES.has(lower) || /^thumb(\.\d+)?\.webp(\.tmp)?$/.test(lower);
    const file = reserved ? 'original-' + name : name;
    const collection = url.searchParams.get('collection') || '';
    const source = url.searchParams.get('source') || '来源不明';
    const ext = (name.split('.').pop() || '').toLowerCase();
    // 编号的真源在库根 metadata.json；索引里的最大号只用来兜底（老库还没有 items/ 时）。
    const id = nextAssetId(libraryDir, maxAssetNumber(db));
    // 先写 .incoming/<id>/，整条素材写完再原子 rename 成 items/<id>/：目录出现 = 素材存在。
    const dir = stage(libraryDir, id);
    const target = path.join(dir, file);
    const tmp = target + '.part';

    let bytes = 0;
    try {
      bytes = await new Promise((resolve, reject) => {
        const out = fs.createWriteStream(tmp);
        let size = 0;
        req.on('data', (c) => { size += c.length; });
        req.on('error', (err) => { out.destroy(); reject(err); });
        out.on('error', reject);
        out.on('finish', () => resolve(size));
        req.pipe(out);
      });
    } catch (err) {
      abort(libraryDir, id);
      throw err;
    }
    if (!bytes) { abort(libraryDir, id); return sendJson(req, res, { error: '空文件' }, 400); }
    fs.renameSync(tmp, target);

    const at = now();
    const asset = {
      id,
      title: name.replace(/\.[^.]+$/, ''),
      type: typeFromExt(ext),
      collection,
      tags: [],
      ext: ext.toUpperCase(),
      dims: typeFromExt(ext) === 'doc' ? 'A4' : '—',
      bytes,
      createdAt: at,
      updatedAt: at,
      lastUsed: null,
      author: '',
      uses: 0,
      favorite: false,
      status: 'ready',
      version: 'v1',
      pages: null,
      duration: null,
      desc: '',
      source,
      art: null,
      frames: [],
      src: null,
      colour: null,
      thumb: typeFromExt(ext) === 'video' ? 'video' : 'none',
      origin: {
        system: 'upload', id, path: itemRelDir(id), file, thumb: null, missing: false,
        ...(reserved ? { originalName: name } : {})
      },
      importBatch: 'upload-' + at,
      dirty: [],
      deletedAt: null,
      schemaVersion: 1
    };
    // 文件先落地（metadata.json 写进暂存目录），再让目录出现在库里，最后才记索引。
    writeMetaIn(dir, fileMetaOf(asset));
    commit(libraryDir, id);
    const inserted = insertAsset(db, asset);
    touch();
    return sendJson(req, res, publicAsset(inserted), 201);
  }

  /** 处理 /api/*；返回 true 表示已处理。 */
  return async function handle(req, res) {
    const url = new URL(req.url, 'http://127.0.0.1');
    const p = decodeURIComponent(url.pathname);
    if (!p.startsWith('/api/')) return false;
    const method = req.method || 'GET';

    try {
      // 插件：/api/plugins 整段独占（列表 + 装卸 + 各插件自己的路由），在核心 if-chain 之前拦掉。
      if (plugins && (p === '/api/plugins' || p.startsWith('/api/plugins/'))) {
        return await plugins.handle(req, res, p, url);
      }
      // 来源监控：GET 列表 / POST 添加 / PATCH 改 / DELETE 删 / POST run 立即跑。
      // kind=space 是 UP 主空间，kind=album 是收藏夹（收藏夹清单以 tools/favorites/albums.json 为准），
      // kind=board 是榜单（Midjourney 探索榜，只有一个，来源与集合都写死）。
      if (p === '/api/watch' && method === 'GET') {
        let albums = [];
        try { albums = loadAlbums().filter((a) => a.enabled); } catch { /* 配置坏了就只列已加的监控 */ }
        const targets = listWatchTargets(db);
        const stats = watchStats(db, targets);
        return sendJson(req, res, {
          targets: targets.map((t) => ({ ...t, stats: stats.get(t.id) })),
          login: { bilibili: fs.existsSync(biliCookieFile()), xiaohongshu: fs.existsSync(xhsCookieFile()) },
          albums
        });
      }
      if (p === '/api/watch' && method === 'POST') {
        const body = await readBody(req);
        const kind = KINDS.includes(body.kind) ? body.kind : 'space';
        const intervalHours = Number(body.intervalHours) || 12;
        const subtitles = body.subtitles !== false;
        const detailLimit = body.detailLimit === undefined ? 50 : Math.max(0, Number(body.detailLimit) || 0);

        // 榜单只有一个、只进一个集合：页面上传什么集合都不认（标签池按集合绑，见 ADR 0022）。
        if (kind === 'board') {
          ensureCollection(db, BOARD.collection);
          const result = addWatchTarget(db, {
            platform: BOARD.platform,
            kind: 'board',
            sourceId: BOARD.sourceId,
            name: BOARD.name,
            collection: BOARD.collection,
            intervalHours
          });
          if (result.error) return sendJson(req, res, { error: result.error }, 409);
          return sendJson(req, res, { target: result.target }, 201);
        }

        if (kind === 'album') {
          const plat = resolvePlatform(body.platform || '');
          const picked = plat
            ? loadAlbums().find((a) => a.platform === plat.id && (a.name === body.album || a.source === body.album))
            : null;
          if (!picked) return sendJson(req, res, { error: '没在 tools/favorites/albums.json 里找到这个收藏夹：先给它加一条配置' }, 400);
          const collection = String(body.collection || picked.collection || '视频转录').trim() || '视频转录';
          ensureCollection(db, collection);
          const result = addWatchTarget(db, {
            platform: picked.platform,
            kind: 'album',
            sourceId: picked.source,
            name: String(body.name || '').trim() || picked.name,
            collection,
            tags: Array.isArray(body.tags) && body.tags.length ? body.tags : (picked.tags.length ? picked.tags : [plat.label]),
            intervalHours,
            subtitles,
            detailLimit
          });
          if (result.error) return sendJson(req, res, { error: result.error }, 409);
          return sendJson(req, res, { target: result.target }, 201);
        }

        const mid = parseSpaceInput(body.spaceUrl || body.mid);
        // 作者卡片上只有作者名和一条 BV 号：现场问 B站 这个视频属于哪个 UP（一次一请求，不预解析）。
        let ownerName = '';
        let resolvedMid = mid;
        if (!resolvedMid && body.bvid) {
          const header = fs.existsSync(biliCookieFile()) ? loadCookieHeader(biliCookieFile(), 'bilibili.com') : '';
          if (!header) {
            return sendJson(req, res, { error: '没有 B站 登录态，解析不了 UP 主：先跑 npm run sync:fav -- login --platform bilibili' }, 400);
          }
          try {
            const owner = await fetchVideoOwner(String(body.bvid), { cookieHeader: header });
            if (!owner) return sendJson(req, res, { error: '这条视频的详情里没有 UP 主 mid' }, 502);
            resolvedMid = owner.mid;
            ownerName = owner.name;
          } catch (err) {
            return sendJson(req, res, { error: '解析 UP 主失败：' + String((err && err.message) || err) }, 502);
          }
        }
        if (!resolvedMid) return sendJson(req, res, { error: '认不出 UP 主：贴 https://space.bilibili.com/<mid> 这样的空间链接' }, 400);
        const collection = String(body.collection || '视频转录').trim() || '视频转录';
        ensureCollection(db, collection);
        const result = addWatchTarget(db, {
          platform: 'bilibili',
          kind: 'space',
          sourceId: resolvedMid,
          // 从卡片加进来时以平台上的名字为准：库里的 author 可能跟 UP 改名后的名字不一致。
          name: ownerName || String(body.name || '').trim() || resolvedMid,
          collection,
          tags: Array.isArray(body.tags) && body.tags.length ? body.tags : ['B站'],
          intervalHours,
          subtitles
        });
        if (result.error) return sendJson(req, res, { error: result.error }, 409);
        return sendJson(req, res, { target: result.target, spaceUrl: spaceUrlOf(resolvedMid) }, 201);
      }
      // 某个集合里的创作者（作者卡片）：现算的派生量，按视频数倒序。三平台各一份，只有 B站 能加进监控。
      if (p === '/api/watch/uploaders' && method === 'GET') {
        const collection = String(url.searchParams.get('collection') || '').trim() || '视频转录';
        const asked = String(url.searchParams.get('platform') || '').trim();
        const platform = ['bilibili', 'xiaohongshu', 'douyin'].includes(asked) ? asked : 'bilibili';
        return sendJson(req, res, { collection, platform, uploaders: uploaderStats(db, collection, platform) });
      }
      if (p.startsWith('/api/watch/')) {
        const rest = p.slice('/api/watch/'.length).split('/');
        const id = Number(rest[0]);
        if (!id) return sendJson(req, res, { error: '缺少监控对象 id' }, 400);
        const target = getWatchTarget(db, id);
        if (!target) return sendJson(req, res, { error: '监控对象不存在' }, 404);
        if (rest[1] === 'run' && method === 'POST') {
          // 立即巡检：先落 running，再异步跑，页面刷新就能看到状态。
          markWatchRun(db, id, { status: 'running' });
          runWatchTarget(db, id, {
            libraryDir,
            cookieFile: biliCookieFile(),
            xhsCookieFile: xhsCookieFile()
          }).catch((err) => console.error('[watch]', err));
          return sendJson(req, res, { ok: true, target: getWatchTarget(db, id) }, 202);
        }
        if (rest[1] === 'assets' && method === 'GET') {
          // 来源素材：只回 id，素材本体用前端已加载的全量快照（/api/bootstrap）拼，避免再传一遍。
          return sendJson(req, res, { ids: watchSourceIds(db, target) });
        }
        if (method === 'PATCH' || method === 'PUT') {
          const body = await readBody(req);
          const patch = {};
          for (const key of ['name', 'collection', 'intervalHours', 'subtitles', 'enabled', 'tags', 'detailLimit']) {
            if (key in body) patch[key] = body[key];
          }
          return sendJson(req, res, { target: updateWatchTarget(db, id, patch) });
        }
        if (method === 'DELETE') {
          return sendJson(req, res, { removed: removeWatchTarget(db, id) });
        }
      }
      if (method === 'GET' && p === '/api/bootstrap') {
        return sendBootstrap(req, res);
      }
      if (method === 'GET' && p === '/api/stats') {
        return sendJson(req, res, { ...statsOf(db), counts: counts(db) });
      }
      // 打标池：集合 → 池文件 → 有序标签清单。UI 用它替代"全库频次 top-14"。
      if (method === 'GET' && p === '/api/pools') {
        return sendJson(req, res, pools.describe());
      }
      // 正文整理技能：skill/ 下的技能文件（每次现读）+ 每个集合的绑定（整理 / 拆解各一份）。
      if (method === 'GET' && p === '/api/skills') {
        const found = listSkills(skillDir);
        return sendJson(req, res, {
          skills: found.skills,
          errors: found.errors,
          collections: collectionSummary(db).map((c) => ({
            name: c.name,
            tidySkill: c.tidySkill,
            decomposeSkill: c.decomposeSkill
          }))
        });
      }
      // 绑定：skill 为空 = 解绑。技能必须存在，且类别要和 kind 对得上。
      if (method === 'PUT' && p === '/api/skills') {
        const body = await readBody(req);
        const collection = String(body.collection || '').trim();
        const skill = String(body.skill || '').trim();
        const kind = String(body.kind || 'tidy').trim();
        if (!SKILL_KINDS.includes(kind)) {
          return sendJson(req, res, { error: 'kind 只能是 ' + SKILL_KINDS.join(' / ') }, 400);
        }
        if (!collectionExists(db, collection)) return sendJson(req, res, { error: '集合不存在' }, 404);
        if (skill) {
          const found = findSkill(skillDir, skill);
          if (!found) return sendJson(req, res, { error: '技能不存在：' + skill }, 400);
          // 静默改归属会让「绑了但输出不对」变成排查半小时的谜，宁可报错。
          if (found.kind !== kind) {
            return sendJson(req, res, { error: '「' + found.name + '」是 ' + found.kind + ' 类技能，不能绑到 ' + kind }, 400);
          }
        }
        setCollectionSkill(db, collection, kind, skill);
        syncCollections();
        touch();
        return sendJson(req, res, {
          collection,
          kind,
          skill,
          collections: collectionSummary(db).map((c) => ({
            name: c.name,
            tidySkill: c.tidySkill,
            decomposeSkill: c.decomposeSkill
          }))
        });
      }
      // LLM 提供商设置：列表（打码）/ 保存（合并 key）/ 测试连接 / 预设 / 拉取模型。
      if (method === 'GET' && p === '/api/settings/llm') {
        return sendJson(req, res, { providers: readLlmProviders(db).map(publicLlmProvider) });
      }
      if (method === 'GET' && p === '/api/settings/llm/presets') {
        return sendJson(req, res, { presets: LLM_PRESETS });
      }
      if (method === 'POST' && p === '/api/settings/llm/models') {
        const body = await readBody(req);
        let base = String(body.base_url || '').trim();
        let key = typeof body.api_key === 'string' && body.api_key.trim() ? body.api_key.trim() : '';
        let model = String(body.model || '').trim();
        let api = String(body.api || 'openai-completions');
        let modelsUrl = String(body.models_url || '').trim();
        if (body.id) {
          const found = readLlmProviders(db).find((x) => x.id === body.id);
          if (found) {
            base = base || found.base_url;
            key = key || found.api_key;
            model = model || found.model;
            api = found.api || api;
            modelsUrl = modelsUrl || found.models_url || '';
          }
        }
        if (!base) return sendJson(req, res, { ok: false, error: '缺少 Base URL' }, 400);
        const url = modelsUrl || (base.replace(/\/$/, '') + '/models');
        try {
          const r = await fetch(url, {
            headers: key ? { Authorization: 'Bearer ' + key } : {},
            signal: AbortSignal.timeout(10000)
          });
          if (!r.ok) return sendJson(req, res, { ok: false, status: r.status, error: 'HTTP ' + r.status });
          const data = await r.json();
          const raw = Array.isArray(data.data) ? data.data
            : Array.isArray(data.models) ? data.models
              : [];
          const models = [...new Set(raw.map((m) => String((m && (m.id || m.name || m.model)) || '')).filter(Boolean))].sort();
          return sendJson(req, res, { ok: true, models });
        } catch (err) {
          return sendJson(req, res, { ok: false, error: String((err && err.message) || err) });
        }
      }
      if (method === 'PUT' && p === '/api/settings/llm') {
        const body = await readBody(req);
        if (!Array.isArray(body.providers)) {
          return sendJson(req, res, { error: 'providers 必须是数组' }, 400);
        }
        const next = normalizeLlmProviders(body.providers, readLlmProviders(db));
        metaSet(db, LLM_SETTINGS_KEY, JSON.stringify({ providers: next }));
        return sendJson(req, res, { providers: next.map(publicLlmProvider) });
      }
      if (method === 'POST' && p === '/api/settings/llm/test') {
        const body = await readBody(req);
        let base = String(body.base_url || '').trim();
        let key = typeof body.api_key === 'string' && body.api_key.trim() ? body.api_key.trim() : '';
        let model = String(body.model || '').trim();
        let api = String(body.api || 'openai-completions');
        let chatPath = String(body.chat_path || '').trim();
        if (body.id) {
          const found = readLlmProviders(db).find((x) => x.id === body.id);
          if (found) {
            base = base || found.base_url;
            key = key || found.api_key;
            model = model || found.model;
            api = found.api || api;
            chatPath = chatPath || found.chat_path || '';
          }
        }
        if (!base) return sendJson(req, res, { ok: false, error: '缺少 Base URL' }, 400);
        const root = base.replace(/\/$/, '');
        const common = { 'Content-Type': 'application/json', 'User-Agent': 'atlas-library/1.0', 'x-opencode-session': 'atlas-' + crypto.randomUUID() };
        try {
          let r;
          if (api === 'anthropic-messages') {
            r = await fetch(root + (chatPath || '/v1/messages'), {
              method: 'POST',
              headers: Object.assign({ 'anthropic-version': '2023-06-01' }, common, key ? { 'x-api-key': key } : {}),
              body: JSON.stringify({ model: model || 'default', max_tokens: 16, messages: [{ role: 'user', content: 'ping' }] }),
              signal: AbortSignal.timeout(8000)
            });
          } else {
            r = await fetch(root + (chatPath || '/chat/completions'), {
              method: 'POST',
              headers: Object.assign({}, common, key ? { Authorization: 'Bearer ' + key } : {}),
              body: JSON.stringify({ model: model || 'default', messages: [{ role: 'user', content: 'ping' }], max_tokens: 16, temperature: 0 }),
              signal: AbortSignal.timeout(8000)
            });
          }
          if (!r.ok) {
            const detail = (await r.text().catch(() => '')).slice(0, 300);
            return sendJson(req, res, { ok: false, status: r.status, error: 'HTTP ' + r.status, detail });
          }
          return sendJson(req, res, { ok: true, status: r.status });
        } catch (err) {
          return sendJson(req, res, { ok: false, error: String((err && err.message) || err) });
        }
      }
      // 提示词与正文不在首屏快照里，全文检索走服务端。
      if (method === 'GET' && p === '/api/search') {
        const q = String(url.searchParams.get('q') || '').trim();
        if (q.length < 2) return sendJson(req, res, { ids: [] });
        const like = '%' + q.replace(/[%_]/g, '') + '%';
        const rows = db.prepare(
          'SELECT id FROM assets WHERE deletedAt IS NULL AND (prompt LIKE ? OR body LIKE ? OR bodyClean LIKE ?) LIMIT 2000'
        ).all(like, like, like);
        return sendJson(req, res, { ids: rows.map((r) => r.id) });
      }
      if (method === 'GET' && p === '/api/export') {
        return sendJson(req, res, {
          schemaVersion: Number(metaGet(db, 'schemaVersion') || 1),
          exportedAt: now(),
          counter: metaGet(db, 'lastId'),
          assets: listAssets(db, { includeDeleted: true }).map(publicAsset)
        });
      }
      if (method === 'POST' && p === '/api/scan') {
        if (!eagleDir) {
          return sendJson(req, res, { error: '没有配置 Eagle 库目录：启动前设置 EAGLE_LIB=<Eagle 库路径>' }, 400);
        }
        const report = await scanEagle(db, eagleDir);
        touch();
        return sendJson(req, res, report);
      }
      if (method === 'POST' && p === '/api/reindex') {
        // 文件是权威：外部改了文件（或整个目录搬进来）之后，网页靠这个把索引追上去。
        const report = reindexLibrary(db, libraryDir);
        touch();
        return sendJson(req, res, report);
      }
      if (method === 'POST' && p === '/api/assets/bulk') {
        const body = await readBody(req);
        const ids = Array.isArray(body.ids) ? body.ids.map(String) : [];
        if (!ids.length) return sendJson(req, res, { error: '缺少素材编号' }, 400);
        // 只做「给一批素材写同一个值」：评分、收藏。不是通用批量编辑器（批量改标签走工具那条路）。
        const patch = {};
        if (body.rating !== undefined) {
          const n = Math.round(Number(body.rating));
          patch.rating = Number.isFinite(n) ? Math.max(0, Math.min(5, n)) : 0;
        }
        if (body.favorite !== undefined) patch.favorite = !!body.favorite;
        if (!Object.keys(patch).length) return sendJson(req, res, { error: '没有要改的字段' }, 400);
        const failed = [];
        for (const id of ids) {
          try {
            editAsset(id, patch, HUMAN_FIELDS);
          } catch (err) {
            failed.push(id);
          }
        }
        touch();
        return sendJson(req, res, { updated: ids.length - failed.length, failed });
      }

      if (method === 'POST' && p === '/api/assets') {
        return uploadAsset(req, res, url);
      }

      if (method === 'POST' && p === '/api/collections') {
        const body = await readBody(req);
        const valid = validateCollectionName(body.name);
        if (valid.error) return sendJson(req, res, { error: valid.error }, 400);
        if (collectionExists(db, valid.name)) return sendJson(req, res, { error: '已存在同名集合' }, 409);
        createCollection(db, valid.name);
        syncCollections();
        touch();
        return sendJson(req, res, { name: valid.name }, 201);
      }

      if (method === 'POST' && p === '/api/collections/reorder') {
        const body = await readBody(req);
        const names = Array.isArray(body.names) ? body.names.map(String) : [];
        if (!names.length) return sendJson(req, res, { error: '缺少排序列表' }, 400);
        reorderCollections(db, names);
        syncCollections();
        touch();
        return sendJson(req, res, collectionSummary(db));
      }

      const coll = /^\/api\/collections\/(.+)$/.exec(p);
      if (coll) {
        const current = coll[1];
        if (!collectionExists(db, current)) return sendJson(req, res, { error: '集合不存在' }, 404);

        if (method === 'PATCH') {
          const body = await readBody(req);
          const valid = validateCollectionName(body.name);
          if (valid.error) return sendJson(req, res, { error: valid.error }, 400);
          if (valid.name !== current && collectionExists(db, valid.name)) {
            return sendJson(req, res, { error: '已存在同名集合' }, 409);
          }
          if (valid.name !== current) {
            renameCollectionAndFiles(current, valid.name);
            touch();
          }
          return sendJson(req, res, { name: valid.name });
        }

        if (method === 'DELETE') {
          const moved = deleteCollection(db, current);
          syncCollections();
          touch();
          return sendJson(req, res, { removed: current, movedAssets: moved });
        }
      }

      const thumb = /^\/api\/thumb\/([^/]+)$/.exec(p);
      if (method === 'GET' && thumb) {
        const asset = getAsset(db, thumb[1]);
        if (!asset) return sendJson(req, res, { error: '素材不存在' }, 404);
        const t = await thumbFile(db, asset, libraryDir, root, Number(url.searchParams.get('frame') || 0));
        if (!t) return sendJson(req, res, { error: '无缩略图' }, 404);
        res.setHeader('X-Thumb-Source', t.source);
        return sendFile(req, res, t.file);
      }

      const file = /^\/api\/file\/([^/]+)$/.exec(p);
      if (method === 'GET' && file) {
        const asset = getAsset(db, file[1]);
        if (!asset) return sendJson(req, res, { error: '素材不存在' }, 404);
        const target = resolveOriginal(asset, root, Number(url.searchParams.get('frame') || 0));
        if (!target) return sendJson(req, res, { error: '原始文件不存在' }, 404);
        return sendFile(req, res, target, {
          download: url.searchParams.has('download'),
          originalName: asset.origin?.system === 'upload' ? asset.origin.originalName : undefined
        });
      }

      const filePath = /^\/api\/assets\/([^/]+)\/file-path$/.exec(p);
      if (method === 'GET' && filePath) {
        const asset = getAsset(db, filePath[1]);
        if (!asset) return sendJson(req, res, { error: '素材不存在' }, 404);
        const target = resolveOriginal(asset, root);
        if (!target) return sendJson(req, res, { error: '原始文件不存在，来源可能已失效' }, 404);
        return sendJson(req, res, { path: target });
      }

      const action = /^\/api\/assets\/([^/]+)(?:\/(trash|restore|tidy|decompose))?$/.exec(p);
      if (action) {
        const id = action[1];
        let asset = getAsset(db, id);
        if (!asset) return sendJson(req, res, { error: '素材不存在' }, 404);

        if (method === 'GET' && !action[2]) return sendJson(req, res, publicAsset(asset));

        if (method === 'PATCH' && !action[2]) {
          const body = await readBody(req);
          asset = getAsset(db, id);
          if (!asset || asset.deletedAt) return sendJson(req, res, { error: '素材不存在' }, 404);
          const patch = {};
          for (const key of HUMAN_FIELDS) {
            if (Object.prototype.hasOwnProperty.call(body, key)) patch[key] = body[key];
          }
          if (patch.source !== undefined && !patch.source) patch.source = '来源不明';
          if (patch.title !== undefined) patch.title = String(patch.title).slice(0, 200);
          // 评分是 0–5 的整数，0 = 未评分。
          if (patch.rating !== undefined) {
            const n = Math.round(Number(patch.rating));
            patch.rating = Number.isFinite(n) ? Math.max(0, Math.min(5, n)) : 0;
          }
          if (patch.tags !== undefined) {
            // 走池校验：池内/正则命中放行；素材上已有的池外标签保留（导入来源不污染池）；
            // 真正新增的池外标签写回池文件后放行（人工现场新建，见 docs/tagging-pools.md）。
            const wanted = Array.isArray(patch.tags) ? patch.tags.map(String) : [];
            patch.tags = pools.reconcile(asset.collection || '', asset.tags || [], wanted).tags;
          }
          const updated = editAsset(id, patch, HUMAN_FIELDS);
          touch();
          return sendJson(req, res, publicAsset(updated));
        }

        if (method === 'POST' && action[2] === 'tidy') {
          if (asset.deletedAt) return sendJson(req, res, { error: '素材不存在' }, 404);
          // 正文整理：原文留在 body，整理版写 bodyClean（可重跑，原文不丢）。
          if (!asset.body) return sendJson(req, res, { error: '这条素材没有正文' }, 400);
          const provider = pickProvider(readLlmProviders(db));
          if (!provider) return sendJson(req, res, { error: '还没有可用的 LLM 提供商，请先在设置里配置' }, 400);
          // 技能：带 skill 字段就是「这一次用这个」（'' = 基础规则），不带才用集合绑定的那个。
          // 显式给了一个不存在的 id 返回 400：静默换成别的规则会骗人。
          const tidyOpts = await readBody(req);
          const explicit = Object.prototype.hasOwnProperty.call(tidyOpts, 'skill');
          const wanted = String(tidyOpts.skill || '').trim();
          let skill = null;
          let skillMissing = '';
          if (explicit) {
            if (wanted) {
              skill = findSkill(skillDir, wanted, 'tidy');
              if (!skill) return sendJson(req, res, { error: '技能不存在或不是整理技能：' + wanted }, 400);
            }
          } else {
            const bound = collectionSkill(db, asset.collection || '', 'tidy');
            skill = findSkill(skillDir, bound, 'tidy');
            // 集合绑的技能后来被删/改名：静默回退基础规则，但把缺失的 id 告诉前端。
            if (!skill && bound) skillMissing = bound;
          }
          try {
            const result = await tidyBody(asset.body, provider, { system: systemPromptFor(skill) });
            const tidyPatch = { bodyClean: result.bodyClean, updatedAt: localIso() };
            const updated = editAsset(id, tidyPatch);
            touch();
            return sendJson(req, res, {
              bodyClean: result.bodyClean,
              chunks: result.chunks,
              truncated: result.truncated,
              model: provider.model,
              skill: skill ? skill.id : '',
              skillName: skill ? skill.name : '',
              skillMissing,
              asset: publicAsset(updated)
            });
          } catch (err) {
            return sendJson(req, res, { error: '整理失败：' + String((err && err.message) || err) }, 502);
          }
        }

        if (method === 'POST' && action[2] === 'decompose') {
          if (asset.deletedAt) return sendJson(req, res, { error: '素材不存在' }, 404);
          // 提示词拆解：原文留在 prompt，拆解写 promptDecomposed（可重跑，原文不丢）。
          // 框架只来自技能，所以没绑拆解技能的集合直接拒绝 —— 不在代码里再抄一份兜底框架。
          if (!asset.prompt) return sendJson(req, res, { error: '这条素材没有提示词' }, 400);
          const bound = collectionSkill(db, asset.collection || '', 'decompose');
          const skill = findSkill(skillDir, bound, 'decompose');
          if (!skill) {
            return sendJson(req, res, {
              error: bound
                ? '拆解技能「' + bound + '」已不存在，请到设置 → 技能里重新绑定'
                : '这个集合还没有绑定拆解技能，请到设置 → 技能里选一个'
            }, 400);
          }
          const provider = pickProvider(readLlmProviders(db));
          if (!provider) return sendJson(req, res, { error: '还没有可用的 LLM 提供商，请先在设置里配置' }, 400);
          // 空白的提示词是请求本身的问题，别让它落进 502「拆解失败」里冒充模型故障。
          const promptText = String(asset.prompt || '').trim();
          if (!promptText) return sendJson(req, res, { error: '这条素材的提示词是空的' }, 400);
          if (promptText.length > PROMPT_LIMIT) {
            return sendJson(req, res, { error: '提示词超过 ' + PROMPT_LIMIT + ' 字，拆解只处理单条提示词' }, 400);
          }
          try {
            const result = await decomposePrompt(promptText, provider, buildDecomposeSystem(skill));
            const decomposePatch = { promptDecomposed: result.decomposed, updatedAt: localIso() };
            const updated = editAsset(id, decomposePatch);
            touch();
            return sendJson(req, res, {
              promptDecomposed: result.decomposed,
              model: provider.model,
              skill: skill.id,
              skillName: skill.name,
              asset: publicAsset(updated)
            });
          } catch (err) {
            return sendJson(req, res, { error: '拆解失败：' + String((err && err.message) || err) }, 502);
          }
        }

        if (method === 'POST' && action[2] === 'trash') {
          // 回收站就是把素材目录移进 .trash/：目录不在库里 = 已删除，索引跟着记时间。
          moveToTrash(libraryDir, id);
          const updated = trashAsset(db, id);
          touch();
          return sendJson(req, res, publicAsset(updated));
        }
        if (method === 'POST' && action[2] === 'restore') {
          restoreFromTrash(libraryDir, id);
          const updated = restoreAsset(db, id);
          touch();
          return sendJson(req, res, publicAsset(updated));
        }
        if (method === 'DELETE' && !action[2]) {
          if (!asset.deletedAt) return sendJson(req, res, { error: '先移入回收站才能彻底删除' }, 409);
          // 先删文件（素材目录），再删索引行：反过来的话崩溃会留下"盘上有、库里没有"的孤儿目录。
          removeFromTrash(libraryDir, id);
          purgeThumbs(libraryDir, asset);
          purgeAsset(db, id);
          touch();
          return sendJson(req, res, { purged: id });
        }
      }

      return sendJson(req, res, { error: '未知接口 ' + method + ' ' + p }, 404);
    } catch (err) {
      console.error('[api]', method, p, err);
      return sendJson(req, res, { error: String(err && err.message || err) }, 500);
    }
  };
}
