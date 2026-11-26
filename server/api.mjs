// HTTP 层：只依赖 node 内置模块。所有写操作都经过 db.mjs，UI 不直接读文件/表。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import {
  getAsset, listAssets, listTrash, insertAsset, writeAsset, trashAsset, restoreAsset,
  purgeAsset, nextId, collectionSummary, counts, publicAsset, HUMAN_FIELDS, metaGet, localIso,
  createCollection, renameCollection, deleteCollection, reorderCollections, validateCollectionName,
  collectionExists
} from './db.mjs';
import { scanEagle } from './scan.mjs';
import { thumbFile, purgeThumbs, originalFile } from './thumbs.mjs';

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

function sendFile(req, res, file, { download = false } = {}) {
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
  if (download) headers['Content-Disposition'] = 'attachment; filename="' + encodeURIComponent(path.basename(file)) + '"';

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

function safeName(name) {
  const base = path.basename(String(name || 'upload')).replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_');
  return base.slice(-120) || 'upload';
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
  delete out.body;
  const origin = out.origin || {};
  delete out.origin;
  out.remote = !!(origin.system && origin.system !== 'seed');
  return out;
}

function typeFromExt(ext) {  if (['mp4', 'mov', 'webm', 'm4v', 'avi', 'mkv'].includes(ext)) return 'video';
  if (['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'avif', 'tif', 'tiff', 'svg', 'heic'].includes(ext)) return 'image';
  return 'doc';
}

export function createApi({ db, root, libraryDir, eagleDir }) {
  let bootstrapCache = null;
  // 首屏载荷 20MB 级：JSON.stringify 与 gzip 各做一次就缓存住，否则每个请求都阻塞事件循环好几秒。
  let bootstrapEncoded = null;
  const touch = () => { bootstrapCache = null; bootstrapEncoded = null; };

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
    const collection = url.searchParams.get('collection') || '';
    const source = url.searchParams.get('source') || '来源不明';
    const ext = (name.split('.').pop() || '').toLowerCase();
    const id = nextId(db);
    const dir = path.join(libraryDir, 'uploads', id);
    fs.mkdirSync(dir, { recursive: true });
    const target = path.join(dir, name);
    const tmp = target + '.part';

    const bytes = await new Promise((resolve, reject) => {
      const out = fs.createWriteStream(tmp);
      let size = 0;
      req.on('data', (c) => { size += c.length; });
      req.on('error', (err) => { out.destroy(); reject(err); });
      out.on('error', reject);
      out.on('finish', () => resolve(size));
      req.pipe(out);
    }).catch((err) => { fs.rmSync(tmp, { force: true }); throw err; });
    if (!bytes) { fs.rmSync(tmp, { force: true }); return sendJson(req, res, { error: '空文件' }, 400); }
    fs.renameSync(tmp, target);

    const at = now();
    const asset = insertAsset(db, {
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
      origin: { system: 'upload', id, path: dir, file: name, thumb: null, missing: false },
      importBatch: 'upload-' + at,
      dirty: [],
      deletedAt: null,
      schemaVersion: 1
    });
    touch();
    return sendJson(req, res, publicAsset(asset), 201);
  }

  /** 处理 /api/*；返回 true 表示已处理。 */
  return async function handle(req, res) {
    const url = new URL(req.url, 'http://127.0.0.1');
    const p = decodeURIComponent(url.pathname);
    if (!p.startsWith('/api/')) return false;
    const method = req.method || 'GET';

    try {
      if (method === 'GET' && p === '/api/bootstrap') {
        return sendBootstrap(req, res);
      }
      if (method === 'GET' && p === '/api/stats') {
        return sendJson(req, res, { ...statsOf(db), counts: counts(db) });
      }
      // 提示词与正文不在首屏快照里，全文检索走服务端。
      if (method === 'GET' && p === '/api/search') {
        const q = String(url.searchParams.get('q') || '').trim();
        if (q.length < 2) return sendJson(req, res, { ids: [] });
        const like = '%' + q.replace(/[%_]/g, '') + '%';
        const rows = db.prepare(
          'SELECT id FROM assets WHERE deletedAt IS NULL AND (prompt LIKE ? OR body LIKE ?) LIMIT 2000'
        ).all(like, like);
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
        const report = await scanEagle(db, eagleDir);
        touch();
        return sendJson(req, res, report);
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
        touch();
        return sendJson(req, res, { name: valid.name }, 201);
      }

      if (method === 'POST' && p === '/api/collections/reorder') {
        const body = await readBody(req);
        const names = Array.isArray(body.names) ? body.names.map(String) : [];
        if (!names.length) return sendJson(req, res, { error: '缺少排序列表' }, 400);
        reorderCollections(db, names);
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
            renameCollection(db, current, valid.name);
            touch();
          }
          return sendJson(req, res, { name: valid.name });
        }

        if (method === 'DELETE') {
          const moved = deleteCollection(db, current);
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
        return sendFile(req, res, target, { download: url.searchParams.has('download') });
      }

      const filePath = /^\/api\/assets\/([^/]+)\/file-path$/.exec(p);
      if (method === 'GET' && filePath) {
        const asset = getAsset(db, filePath[1]);
        if (!asset) return sendJson(req, res, { error: '素材不存在' }, 404);
        const target = resolveOriginal(asset, root);
        if (!target) return sendJson(req, res, { error: '原始文件不存在，来源可能已失效' }, 404);
        return sendJson(req, res, { path: target });
      }

      const action = /^\/api\/assets\/([^/]+)(?:\/(trash|restore))?$/.exec(p);
      if (action) {
        const id = action[1];
        const asset = getAsset(db, id);
        if (!asset) return sendJson(req, res, { error: '素材不存在' }, 404);

        if (method === 'GET' && !action[2]) return sendJson(req, res, publicAsset(asset));

        if (method === 'PATCH' && !action[2]) {
          const body = await readBody(req);
          const patch = {};
          for (const key of HUMAN_FIELDS) {
            if (Object.prototype.hasOwnProperty.call(body, key)) patch[key] = body[key];
          }
          if (patch.source !== undefined && !patch.source) patch.source = '来源不明';
          if (patch.title !== undefined) patch.title = String(patch.title).slice(0, 200);
          if (patch.tags !== undefined) patch.tags = Array.isArray(patch.tags) ? patch.tags.map(String).slice(0, 40) : [];
          const updated = writeAsset(db, id, patch, { humanFields: HUMAN_FIELDS });
          touch();
          return sendJson(req, res, publicAsset(updated));
        }

        if (method === 'POST' && action[2] === 'trash') {
          const updated = trashAsset(db, id);
          touch();
          return sendJson(req, res, publicAsset(updated));
        }
        if (method === 'POST' && action[2] === 'restore') {
          const updated = restoreAsset(db, id);
          touch();
          return sendJson(req, res, publicAsset(updated));
        }
        if (method === 'DELETE' && !action[2]) {
          if (!asset.deletedAt) return sendJson(req, res, { error: '先移入回收站才能彻底删除' }, 409);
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
