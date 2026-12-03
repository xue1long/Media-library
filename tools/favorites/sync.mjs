#!/usr/bin/env node
// 收藏夹 → 素材库的导入器（平台无关）：吃采集产物（快照），按 origin.id 幂等 upsert 进集合。
// 平台差异全部在 platforms/*.mjs 里：URL 怎么拼、来源怎么记、简介从哪来。
//
// 三条不变量：重跑时未变的笔记零写入（updatedAt 不动）、dirty 里的人工字段不被覆盖、
// 库里条数与平台标注数的差额在报告里逐条解释。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  openDb, maxAssetNumber, insertAsset, writeAsset, getAsset, transaction, ensureCollection, localIso
} from '../../server/db.mjs';
import {
  createItem, itemDir, itemRelDir, writeMeta, writeTexts, nextId as nextAssetId
} from '../../server/assetdir.mjs';
import { resolvePlatform } from './platforms/index.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(HERE, '..', '..');
export const ALBUMS_FILE = path.join(HERE, 'albums.json');
const LICENSE = '版权归原作者，个人检索用';
const GALLERY = path.join('gallery', 'bili');

// 长文本进单独文件，其余人工字段进 metadata.json（ADR 0028）。
const TEXT_KEYS = new Set(['body', 'bodyClean', 'prompt', 'promptDecomposed', 'desc']);

/** 把一次 patch 落到素材目录；老布局（gallery/）的素材没有素材目录，跳过。 */
function persistPatchFiles(libraryDir, id, patch) {
  const dir = itemDir(libraryDir, id);
  if (!fs.existsSync(dir)) return;
  const texts = {};
  const meta = {};
  for (const [key, value] of Object.entries(patch)) {
    if (TEXT_KEYS.has(key)) texts[key] = value;
    else meta[key] = value;
  }
  if (Object.keys(meta).length) writeMeta(libraryDir, id, meta);
  if (Object.keys(texts).length) writeTexts(libraryDir, id, texts);
}

/** 写一个文件到指定目的地（数据或硬链接/复制）。 */
function writeFileTo(dst, file) {
  if (file.data) { fs.writeFileSync(dst, file.data); return; }
  const src = file.linkFrom || file.copyFrom;
  try { fs.linkSync(src, dst); } catch { fs.copyFileSync(src, dst); }
}

/** 写进素材目录，返回目录内的文件名（origin.files 用它）。 */
function writeFileInto(dir, file) {
  const dst = path.join(dir, path.basename(file.name));
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  writeFileTo(dst, file);
  return path.basename(file.name);
}

/* ---------------- 配置与快照定位 ---------------- */

export function loadAlbums(file = ALBUMS_FILE) {
  const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  const list = Array.isArray(raw) ? raw : raw.albums || [];
  return list
    .filter((a) => a && (a.source || a.boardId) && resolvePlatform(a.platform || 'xiaohongshu'))
    .map((a) => ({
      platform: resolvePlatform(a.platform || 'xiaohongshu').id,
      name: String(a.name || a.source || a.boardId),
      source: String(a.source || a.boardId),
      collection: String(a.collection || '视频转录'),
      tags: Array.isArray(a.tags) && a.tags.length ? a.tags.map(String) : [],
      enabled: a.enabled !== false
    }));
}

/** 选收藏夹：不给名字取所有启用的；名字或 source 都能匹配，可再用平台名收窄。 */
export function selectAlbums(albums, wanted, platformName = '') {
  const platform = platformName ? resolvePlatform(platformName) : null;
  const pool = platform ? albums.filter((a) => a.platform === platform.id) : albums;
  if (!wanted) return pool.filter((a) => a.enabled);
  return pool.filter((a) => a.name === wanted || a.source === wanted);
}

/** 文件名安全的收藏夹名：保留中文，只把路径分隔符与空白压掉。 */
export function slugOf(name) {
  return String(name).replace(/[\\/:*?"<>|\s]+/g, '-').replace(/^-+|-+$/g, '') || 'album';
}

/**
 * 找这个收藏夹最新的一份快照。
 * 小红书兼容旧命名的 xhs-board-<日期>.json（第一次采集的产物），免得为了改名重采。
 */
export function latestSnapshot(album, reportsDir = path.join(ROOT, 'reports')) {
  const platform = resolvePlatform(album.platform);
  if (!platform || !fs.existsSync(reportsDir)) return '';
  const prefix = platform.snapshotPrefix + '-' + slugOf(album.name) + '-';
  const files = fs.readdirSync(reportsDir).filter((f) => f.startsWith(prefix) && f.endsWith('.json')).sort();
  if (files.length) return path.join(reportsDir, files[files.length - 1]);
  if (platform.id !== 'xiaohongshu') return '';
  const legacy = fs.readdirSync(reportsDir).filter((f) => /^xhs-board-\d{4}-\d{2}-\d{2}\.json$/.test(f)).sort();
  return legacy.length ? path.join(reportsDir, legacy[legacy.length - 1]) : '';
}

/* ---------------- 快照解析 ---------------- */

/** 快照里的 key 兼容 snake_case / camelCase，其余一律按缺省处理。 */
export function normalizeSnapshot(raw) {
  const boardRaw = raw.board || raw.boardInfo || {};
  const board = {
    id: String(boardRaw.id || boardRaw.board_id || ''),
    title: String(boardRaw.title || boardRaw.name || ''),
    noteCount: Number(boardRaw.noteCount || boardRaw.note_count || 0) || 0
  };
  const notes = [];
  for (const item of Array.isArray(raw.notes) ? raw.notes : []) {
    const noteId = String(item.note_id || item.noteId || item.id || '');
    if (!noteId) continue;
    notes.push({
      noteId,
      token: String(item.xsec_token || item.xsecToken || ''),
      title: String(item.title || ''),
      author: String(item.author || ''),
      isVideo: item.is_video === undefined ? !!item.isVideo : !!item.is_video,
      cover: String(item.cover || ''),
      likes: String(item.likes || item.liked_count || ''),
      collects: String(item.collects || item.collected_count || ''),
      publishedAt: String(item.published_at || item.publishedAt || ''),
      // 有的平台（抖音）列表里就带简介，不用再开详情页。
      body: String(item.body || item.desc || '')
    });
  }
  return { board, notes };
}

function magicExt(buf) {
  if (buf.length > 3 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return '.png';
  if (buf.length > 2 && buf[0] === 0xff && buf[1] === 0xd8) return '.jpg';
  if (buf.length > 11 && buf.subarray(0, 4).toString('latin1') === 'RIFF' && buf.subarray(8, 12).toString('latin1') === 'WEBP') return '.webp';
  if (buf.length > 2 && buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46) return '.gif';
  return '.jpg';
}

async function defaultDownloader(url, referer) {
  const res = await fetch(url, {
    headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36', Accept: 'image/*', Referer: referer || '' },
    signal: AbortSignal.timeout(15000)
  });
  if (!res.ok) throw new Error('HTTP ' + res.status);
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length < 512) throw new Error('响应过小');
  return buf;
}

function shortTitle(text, max = 40) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  if (!clean) return '(未命名)';
  if (clean.length <= max) return clean;
  let cut = clean.slice(0, max);
  // 别把 emoji 切成半个（孤立代理项写进库会变 �，读回来永远和旧值不等，重跑就会反复重写）。
  if (/[\uD800-\uDBFF]$/.test(cut)) cut = cut.slice(0, -1);
  return cut + '…';
}

function descOf(note, label) {
  const parts = [label, note.isVideo ? '视频' : '图文'];
  if (note.likes) parts.push('赞' + note.likes);
  if (note.collects) parts.push('藏' + note.collects);
  return parts.join(' · ');
}

function tagsOf(note, detail, baseTags, label) {
  const tags = baseTags.length ? [...baseTags] : [label];
  for (const topic of (detail && detail.tags) || []) {
    const text = String(topic).trim();
    if (text && !tags.includes(text)) tags.push(text);
  }
  return tags.slice(0, 40);
}

/* ---------------- 主流程 ---------------- */

/**
 * 同步一个收藏夹。fetchDetail / downloader 可注入（测试用），默认走真网络。
 * 返回对账报告；reportDir 非空且非 dry-run 时落 fav-sync-<平台>-<收藏夹>-<时间>.json。
 */
export async function syncAlbum({
  snapshotPath = null, snapshot = null, libraryDir, album, platform, dryRun = false, backfill = false,
  details = true, download = true, limit = 0, gap = 350, cookieFile = null,
  subtitles = false, subtitleGap = 800,
  fetchDetail = null, fetchSubtitle = null, downloader = defaultDownloader, reportDir = null, now = new Date(),
  onProgress = null
} = {}) {
  const plat = platform || resolvePlatform(album && album.platform);
  if (!plat) throw new Error('未知平台：' + (album && album.platform));
  const cfg = {
    name: String((album && album.name) || ''),
    collection: String((album && album.collection) || '视频转录'),
    tags: (album && Array.isArray(album.tags)) ? album.tags.map(String) : []
  };

  // 快照可以来自文件（采集器产物），也可以直接给对象（监控巡检在内存里拼）。
  const raw = snapshot || JSON.parse(fs.readFileSync(snapshotPath, 'utf8'));
  const { board, notes: allNotes } = normalizeSnapshot(raw);
  const boardId = board.id || String((album && album.source) || '');
  const notes = limit ? allNotes.slice(0, limit) : allNotes;
  const galleryRoot = path.join(libraryDir, GALLERY);
  const detailFetcher = fetchDetail || (details ? plat.makeDetailFetcher({ cookieFile }) : null);
  const subtitleFetcher = fetchSubtitle
    || (subtitles && plat.makeSubtitleFetcher ? plat.makeSubtitleFetcher({ cookieFile }) : null);

  const db = openDb(libraryDir);
  if (!dryRun) ensureCollection(db, cfg.collection);

  // 封面文件名是 <笔记id>.<ext>，扩展名由下载内容决定；先扫一遍目录，别为已有封面重下。
  const coverDir = path.join(galleryRoot, plat.gallerySubdir);
  const coverByNote = new Map();
  if (fs.existsSync(coverDir)) {
    for (const file of fs.readdirSync(coverDir)) {
      const dot = file.lastIndexOf('.');
      if (dot > 0) coverByNote.set(file.slice(0, dot), file);
    }
  }

  const known = new Map();
  for (const row of db.prepare('SELECT id, origin, title, deletedAt FROM assets').all()) {
    try {
      const origin = JSON.parse(row.origin || '{}');
      if (origin.id) known.set(origin.id, { id: row.id, title: row.title, deletedAt: row.deletedAt || null });
    } catch {}
  }

  const report = {
    generatedAt: localIso(now), dryRun, snapshot: snapshotPath || '(memory)', platform: plat.id, album: cfg.name,
    board: { id: boardId, title: board.title || cfg.name, noteCount: board.noteCount },
    snapshotNotes: allNotes.length, processed: 0,
    imported: 0, updated: 0, unchanged: 0, skippedDeleted: 0,
    detailFetched: 0, detailSkippedNoToken: 0, detailFailed: [], stoppedByRateLimit: false,
    subtitleFetched: 0, subtitleNone: 0, subtitleSkipped: 0, subtitleFailed: [],
    coverDownloaded: 0, coverReused: 0, coverFailed: [],
    missingFromSnapshot: [], countCheck: null
  };
  const batchId = plat.snapshotPrefix + '-' + slugOf(cfg.name) + '-' + localIso(now).slice(0, 10);
  // 巡检拿它做「本轮新入」的标签筛选（打标脚本的 --batch），不另算一遍批次名。
  report.importBatch = batchId;
  let blockedStreak = 0;
  let stopping = false;

  for (const note of notes) {
    if (stopping) break;
    report.processed += 1;
    const originId = plat.id + ':' + note.noteId;
    const existing = known.get(originId);
    if (existing && existing.deletedAt) { report.skippedDeleted += 1; continue; }
    const current = existing ? getAsset(db, existing.id) : null;

    let detail = null;
    if (detailFetcher && !note.body) {
      if (plat.id === 'xiaohongshu' && !note.token) report.detailSkippedNoToken += 1;
      else {
        try {
          detail = await detailFetcher(note, boardId);
          report.detailFetched += 1;
          blockedStreak = 0;
        } catch (err) {
          const message = String((err && err.message) || err);
          report.detailFailed.push({ noteId: note.noteId, error: message });
          // 被风控就别继续撞了——重试只会把惩罚窗口续长。
          if (/^blocked/.test(message)) {
            blockedStreak += 1;
            if (blockedStreak >= 4) { stopping = true; report.stoppedByRateLimit = true; }
          }
        }
        if (gap) await new Promise((r) => setTimeout(r, gap + Math.floor(Math.random() * 250)));
      }
    }

    // 字幕：只有平台支持且配了登录态才做。已经拿到过的跳过，重跑只补剩下的。
    let subtitle = null;
    if (subtitleFetcher) {
      // 只给「没有正文」的视频抓字幕：已经有正文的（老数据是 AI 摘要）一律不碰，也不浪费请求。
      const hasBody = Boolean(current && current.body);
      const attempted = Boolean(current && current.origin && current.origin.subtitle);
      if (hasBody || attempted) report.subtitleSkipped += 1;
      else {
        try {
          subtitle = await subtitleFetcher(note);
          if (subtitle && subtitle.state === 'ok') report.subtitleFetched += 1;
          else report.subtitleNone += 1;
          blockedStreak = 0;
        } catch (err) {
          const message = String((err && err.message) || err);
          report.subtitleFailed.push({ noteId: note.noteId, error: message });
          if (/^blocked/.test(message)) {
            blockedStreak += 1;
            if (blockedStreak >= 4) { stopping = true; report.stoppedByRateLimit = true; }
          }
        }
        if (subtitleGap) await new Promise((r) => setTimeout(r, subtitleGap + Math.floor(Math.random() * 300)));
      }
    }

    // 封面：本地已有的（老 gallery/ 里的）先复用，没有再下载。落到哪由下面的布局决定。
    let coverFile = null; // { name, data | linkFrom }
    const reused = coverByNote.get(note.noteId);
    if (reused) {
      coverFile = { name: reused, linkFrom: path.join(coverDir, reused) };
      report.coverReused += 1;
    } else if (note.cover && download && !dryRun) {
      try {
        const buf = await downloader(note.cover, plat.referer);
        coverFile = { name: note.noteId + magicExt(buf.subarray(0, 16)), data: buf };
        report.coverDownloaded += 1;
      } catch (err) {
        report.coverFailed.push({ noteId: note.noteId, error: String((err && err.message) || err) });
      }
    }

    const publishedAt = (detail && detail.time ? localIso(new Date(detail.time)) : '') || note.publishedAt || '';
    // 正文的优先级：字幕原文 > 列表里的简介 > 详情页简介。字幕才是「正文」该放的东西。
    const subtitleText = subtitle && subtitle.state === 'ok' ? subtitle.text : '';
    const body = subtitleText || note.body || (detail && detail.desc ? detail.desc : '');
    const source = plat.sourceUrl(note, boardId);
    const boundary = { id: boardId, title: report.board.title, noteCount: board.noteCount };
    // originSlot：这次同步代表哪种来源边界。收藏夹写 album、UP 巡检写 up，
    // 一份素材可能同时被两边命中，各记各的槽位，不能互相清掉。
    const slot = (album && album.originSlot) || 'album';
    const extra = (album && album.originExtra) || {};
    const originBase = {
      system: plat.system,
      id: originId,
      platform: plat.id,
      ...extra,
      [slot]: { ...(extra[slot] || {}), ...boundary },
      ...(note.token ? { token: note.token } : {}),
      boardUrl: plat.stableUrl(note, boardId),
      ...(subtitle ? { subtitle: { state: subtitle.state, lan: subtitle.lan || '', at: localIso(now) } } : {}),
      missing: false
    };
    // 新布局的素材写自己的目录；老布局（gallery/）的素材在迁移前保持原样。
    const dirOf = existing ? itemDir(libraryDir, existing.id) : null;
    const usesItemDir = existing ? fs.existsSync(dirOf) : true;

    if (existing) {
      const dirty = new Set(current.dirty || []);
      const human = (key) => !dirty.has(key);
      const patch = {};
      // 只补空、只覆盖「非人工字段」；值没变的字段不进 patch，重跑才可能零写入。
      const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
      const want = (key, value, { allowEmpty = false } = {}) => {
        const filled = allowEmpty ? value !== '' : Boolean(value);
        if (filled && !same(value, current[key])) patch[key] = value;
      };
      if (publishedAt && !current.publishedAt) patch.publishedAt = publishedAt;
      // 只补空：有正文的素材（人工的、或老数据的 AI 摘要）永远不被字幕顶掉。
      if (body && human('body') && !current.body) patch.body = body;
      if (human('title')) want('title', shortTitle(note.title));
      if (human('author') && !current.author) patch.author = note.author;
      if (human('desc') && !current.desc) patch.desc = descOf(note, plat.label);
      if (human('tags') && detail && detail.tags && detail.tags.length) want('tags', tagsOf(note, detail, cfg.tags, plat.label));
      if (human('source') && !current.source) patch.source = source;
      const status = (patch.body || current.body) ? 'ready' : 'index-only';
      if (human('status') && status !== current.status) patch.status = status;
      // 封面落在哪：新布局进素材目录，老布局仍进 gallery/（迁移前两套并存）。
      let coverName = '';
      if (coverFile && !dryRun) {
        if (usesItemDir) {
          coverName = writeFileInto(dirOf, coverFile);
        } else {
          const dst = path.join(galleryRoot, plat.gallerySubdir, coverFile.name);
          fs.mkdirSync(path.dirname(dst), { recursive: true });
          writeFileTo(dst, coverFile);
          coverName = plat.gallerySubdir + '/' + coverFile.name;
          coverByNote.set(note.noteId, coverFile.name);
        }
      }
      if (coverFile) {
        if (!(current.frames || []).length) patch.frames = [0];
        if (current.thumb !== 'ready') patch.thumb = 'ready';
      }
      const origin = {
        ...originBase,
        // 比较和落库都用运行期绝对路径：decode 出来的 current.origin.path 就是绝对的，
        // 这里再用相对路径比，每次都会被判成"变了"，重跑就不幂等了。
        path: usesItemDir ? itemDir(libraryDir, existing.id) : ((current.origin && current.origin.path) || galleryRoot),
        files: coverName ? [coverName] : ((current.origin && current.origin.files) || []).slice(),
        thumbs: coverName ? [coverName] : ((current.origin && current.origin.thumbs) || []).slice()
      };
      // 与库里已有的 origin 合并：这一轮没管的键（字幕状态、另一种来源边界）原样保留。
      if (current && current.origin) Object.assign(origin, { ...current.origin, ...origin });
      if (JSON.stringify(current.origin || {}) !== JSON.stringify(origin)) patch.origin = origin;
      if (!Object.keys(patch).length) { report.unchanged += 1; continue; }
      // 只有 token/收藏夹这类来源信息变了时不动 updatedAt，免得整库排序被一次同步刷乱。
      // --backfill（补历史字段）同理：那是补旧账，不是「最近用过」，一样不动。
      if (!backfill && Object.keys(patch).some((k) => k !== 'origin')) patch.updatedAt = localIso(now);
      if (!dryRun) {
        writeAsset(db, existing.id, patch);
        // 索引是下游：新布局的素材改动要同时落到它自己的目录里
        if (usesItemDir) persistPatchFiles(libraryDir, existing.id, patch);
      }
      report.updated += 1;
      continue;
    }

    if (dryRun) { report.imported += 1; continue; }
    const created = publishedAt || localIso(now);
    const id = nextAssetId(libraryDir, maxAssetNumber(db));
    const files = coverFile ? [coverFile.name] : [];
    const origin = { ...originBase, path: itemRelDir(id), files, thumbs: files.slice() };
    const meta = {
      id,
      title: shortTitle(note.title),
      type: 'doc',
      collection: cfg.collection,
      tags: tagsOf(note, detail, cfg.tags, plat.label),
      ext: body ? 'MD' : 'LINK',
      publishedAt: publishedAt || null,
      author: note.author || '',
      source,
      credit: (note.author ? note.author + ' · ' : '') + plat.label,
      license: LICENSE,
      status: body ? 'ready' : 'index-only',
      frames: files.map((_, i) => i),
      origin,
      importBatch: batchId,
      createdAt: created,
      updatedAt: created
    };
    // 一素材一目录：封面和正文都进这条素材自己的目录（ADR 0028）
    createItem(libraryDir, id, {
      meta,
      texts: { body: body || '', desc: descOf(note, plat.label) },
      files: coverFile ? [coverFile] : []
    });
    const row = {
      id,
      title: meta.title,
      type: 'doc',
      collection: cfg.collection,
      tags: meta.tags,
      ext: meta.ext,
      dims: '—',
      bytes: body ? Buffer.byteLength(body) : 0,
      createdAt: created,
      updatedAt: created,
      publishedAt: publishedAt || null,
      lastUsed: null,
      shotAt: null,
      author: meta.author,
      uses: 0,
      favorite: false,
      status: meta.status,
      version: 'v1',
      pages: null,
      duration: null,
      desc: descOf(note, plat.label),
      source,
      prompt: null,
      credit: meta.credit,
      license: LICENSE,
      art: null,
      frames: meta.frames,
      src: null,
      colour: null,
      thumb: files.length ? 'ready' : 'none',
      body: body || null,
      origin,
      importBatch: batchId,
      dirty: [],
      deletedAt: null,
      schemaVersion: 1
    };
    transaction(db, () => insertAsset(db, row));
    known.set(originId, { id: row.id, title: row.title, deletedAt: null });
    report.imported += 1;
    if (onProgress && report.processed % 10 === 0) {
      onProgress({ seen: notes.length, total: allNotes.length, processed: report.processed, imported: report.imported, updated: report.updated });
    }
    if (report.processed % 25 === 0) {
      console.log('进度 ' + report.processed + '/' + notes.length + '（新增 ' + report.imported + '，更新 ' + report.updated + '，未变 ' + report.unchanged + '，详情失败 ' + report.detailFailed.length + '）');
    }
  }

  // 库里挂着这个收藏夹、但快照里已经没有的：只报告，不动它们。
  // 用「整份快照」判定，不能用 --limit 切过的那一段，否则剩下的会被误判成已移出。
  const seen = new Set(allNotes.map((n) => plat.id + ':' + n.noteId));
  for (const [originId, info] of known) {
    if (seen.has(originId) || !originId.startsWith(plat.id + ':')) continue;
    const row = db.prepare('SELECT origin, deletedAt FROM assets WHERE id = ?').get(info.id);
    if (!row || row.deletedAt) continue;
    let saved = null;
    try { saved = JSON.parse(row.origin || '{}').album || null; } catch {}
    if (saved && saved.id === boardId) report.missingFromSnapshot.push({ assetId: info.id, originId, title: info.title });
  }

  const inLibrary = Number(db.prepare(
    "SELECT COUNT(*) AS n FROM assets WHERE deletedAt IS NULL AND collection = ? AND origin LIKE ?"
  ).get(cfg.collection, '%"id":"' + plat.id + ':%').n);
  report.countCheck = {
    library: inLibrary,
    snapshot: allNotes.length,
    boardNoteCount: board.noteCount,
    notCollected: board.noteCount ? Math.max(0, board.noteCount - allNotes.length) : null,
    notInAlbum: report.missingFromSnapshot.length,
    balanced: board.noteCount
      ? inLibrary + report.missingFromSnapshot.length + Math.max(0, board.noteCount - allNotes.length) >= board.noteCount
      : null
  };
  db.close();

  if (reportDir && !dryRun) {
    fs.mkdirSync(reportDir, { recursive: true });
    const stamp = localIso(now).replace(/[:]/g, '');
    report.reportFile = path.join(reportDir, 'fav-sync-' + plat.id + '-' + slugOf(cfg.name) + '-' + stamp + '.json');
    fs.writeFileSync(report.reportFile, JSON.stringify(report, null, 2), 'utf8');
  }
  return report;
}
