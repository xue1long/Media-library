// 把 bilibili-subtitle-fetch 的产物与目录导进素材库。
// 口径（ADR 0010）：CSV 的 3,412 行是全集（元数据 + 链接 + 封面），能匹配到产物的把正文带上；
// 本地已有封面优先用，缺的按 CSV 封面链接补下载，失败就留占位并进对账清单。
//
//   node tools/import-bili.mjs               导入
//   node tools/import-bili.mjs --dry-run     只统计
//   node tools/import-bili.mjs --no-download 只用本地封面，不联网
import fs from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { openDb, maxAssetNumber, insertAsset, writeAsset, transaction, ensureCollection, localIso } from '../server/db.mjs';
import { createItem, itemRelDir, nextId as nextAssetId, writeMeta } from '../server/assetdir.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const PLATFORM_LABEL = { bilibili: 'B站', douyin: '抖音', xiaohongshu: '小红书' };
const PLATFORM_REFERER = {
  bilibili: 'https://www.bilibili.com/',
  douyin: 'https://www.douyin.com/',
  xiaohongshu: 'https://www.xiaohongshu.com/'
};
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
export const COLLECTION = '视频转录';

/* ---------------- 基础工具 ---------------- */

/** 最小 RFC4180 解析：支持引号、双引号转义、字段内逗号。 */
export function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') { field += '"'; i += 1; } else quoted = false;
      } else field += ch;
      continue;
    }
    if (ch === '"') { quoted = true; continue; }
    if (ch === ',') { row.push(field); field = ''; continue; }
    if (ch === '\n') { row.push(field); rows.push(row); row = []; field = ''; continue; }
    if (ch === '\r') continue;
    field += ch;
  }
  if (field.length || row.length) { row.push(field); rows.push(row); }
  return rows.filter((r) => r.some((c) => c.trim() !== ''));
}

function magicExt(buf) {
  if (buf.length > 3 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return '.png';
  if (buf.length > 2 && buf[0] === 0xff && buf[1] === 0xd8) return '.jpg';
  if (buf.length > 11 && buf.subarray(0, 4).toString('latin1') === 'RIFF' && buf.subarray(8, 12).toString('latin1') === 'WEBP') return '.webp';
  if (buf.length > 2 && buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46) return '.gif';
  return '.bin';
}

function splitFrontmatter(text) {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(text);
  if (!m) return { data: {}, body: text.trim() };
  let data = {};
  try { data = YAML.parse(m[1]) || {}; } catch {}
  return { data, body: m[2].trim() };
}

function dateOf(value) {
  const text = String(value || '').trim();
  return /^\d{4}-\d{2}-\d{2}/.test(text) ? text.slice(0, 10) + 'T00:00:00' : null;
}

function shortTitle(text, max = 40) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  if (!clean) return '(未命名)';
  return clean.length > max ? clean.slice(0, max) + '…' : clean;
}

async function defaultDownloader(url, referer) {
  const res = await fetch(url, {
    headers: { 'User-Agent': UA, Referer: referer, Accept: 'image/*' },
    signal: AbortSignal.timeout(15000)
  });
  if (!res.ok) throw new Error('HTTP ' + res.status);
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length < 512) throw new Error('响应过小');
  return buf;
}

/* ---------------- 主流程 ---------------- */

export async function importBili({
  srcRoot, libraryDir, dryRun = false, noDownload = false, downloader = defaultDownloader,
  reportDir = null, now = new Date()
} = {}) {
  const csvPath = path.join(srcRoot, '媒体库-导入-3412行.csv');
  if (!fs.existsSync(csvPath)) throw new Error('找不到 CSV：' + csvPath);

  const rawRows = parseCsv(fs.readFileSync(csvPath, 'utf8'));
  const header = rawRows[0].map((h) => h.trim());
  const col = (name) => header.indexOf(name);
  const rows = rawRows.slice(1).map((cells) => {
    const get = (name) => (col(name) >= 0 ? String(cells[col(name)] || '').trim() : '');
    return {
      title: get('标题'), videoId: get('视频ID'), platform: get('平台') || 'bilibili',
      status: get('任务状态'), uploader: get('UP主'), sourceUrl: get('来源链接'),
      summary: get('摘要'), coverUrl: get('封面链接'), wikiUrl: get('wiki摘要'),
      uploadedAt: get('上传时间'), downloadedAt: get('下载时间')
    };
  }).filter((r) => r.videoId);

  const bodyDir = {
    bilibili: path.join(srcRoot, '10_raw', '01_B站视频转录'),
    douyin: path.join(srcRoot, '10_raw', '02_抖音视频转录')
  };
  const scratch = path.join(srcRoot, '.scratch');
  const coverByKey = new Map();
  const biliManifest = path.join(scratch, 'bili_covers', 'manifest.json');
  if (fs.existsSync(biliManifest)) {
    for (const item of JSON.parse(fs.readFileSync(biliManifest, 'utf8'))) {
      const file = path.join(srcRoot, String(item.raw || '').replace(/\\/g, '/'));
      if (item.bvid && fs.existsSync(file)) coverByKey.set('bilibili:' + item.bvid, file);
    }
  }
  const xhsManifest = path.join(scratch, 'covers_all', 'manifest.json');
  if (fs.existsSync(xhsManifest)) {
    for (const item of JSON.parse(fs.readFileSync(xhsManifest, 'utf8'))) {
      const file = path.join(srcRoot, String(item.png || '').replace(/\\/g, '/'));
      if (item.noteId && fs.existsSync(file)) coverByKey.set('xiaohongshu:' + item.noteId, file);
    }
  }

  const db = openDb(libraryDir);
  if (!dryRun) ensureCollection(db, COLLECTION);

  // 已导入的按 platform:videoId 对齐，记下 id 与发布时间，用来回填老记录。
  const known = new Map();
  for (const row of db.prepare("SELECT id, origin, publishedAt FROM assets WHERE origin LIKE '%\"system\":\"bili\"%'").all()) {
    try {
      const origin = JSON.parse(row.origin);
      if (origin.id) known.set(origin.id, { id: row.id, publishedAt: row.publishedAt || '' });
    } catch {}
  }

  const report = {
    rows: rows.length, imported: 0, skippedDup: 0, publishedBackfill: 0, withBody: 0, indexOnly: 0,
    coverLocal: 0, coverDownloaded: 0, coverMissing: 0, coverFailed: [], bodyMissing: [],
    perPlatform: {}, perPlatformBody: {}
  };
  const batchId = 'bili-' + localIso(now).slice(0, 10);
  let pending = [];
  const flush = () => {
    if (!pending.length) return;
    transaction(db, () => { for (const row of pending) insertAsset(db, row); });
    pending = [];
  };

  for (const row of rows) {
    const platform = row.platform;
    const label = PLATFORM_LABEL[platform] || platform;
    const key = platform + ':' + row.videoId;
    report.perPlatform[platform] = (report.perPlatform[platform] || 0) + 1;
    const existing = known.get(key);
    if (existing) {
      // 已导入：只补发布时间（老记录当年没这列），不碰其它字段。
      const published = dateOf(row.uploadedAt);
      if (published && !existing.publishedAt && !dryRun) {
        writeAsset(db, existing.id, { publishedAt: published });
        // 文件才是权威：发布时间也要落进素材目录的 metadata.json
        try { writeMeta(libraryDir, existing.id, { publishedAt: published }); } catch { /* 老布局素材没有素材目录 */ }
        existing.publishedAt = published;
        report.publishedBackfill += 1;
      } else if (published && !existing.publishedAt) {
        report.publishedBackfill += 1;
      }
      report.skippedDup += 1;
      continue;
    }

    let body = '';
    let bodyExt = '';
    const tags = [label];
    const dir = bodyDir[platform];
    if (dir) {
      const mdFile = path.join(dir, row.videoId + '.md');
      const txtFile = path.join(dir, row.videoId + '.txt');
      if (fs.existsSync(mdFile)) {
        const parsed = splitFrontmatter(fs.readFileSync(mdFile, 'utf8'));
        body = parsed.body;
        bodyExt = 'MD';
        for (const axis of ['内容域', '子主题', '资料形态']) {
          const value = parsed.data[axis];
          for (const item of Array.isArray(value) ? value : value ? [value] : []) {
            const text = String(item).trim();
            if (text && !tags.includes(text)) tags.push(text);
          }
        }
      } else if (fs.existsSync(txtFile)) {
        body = fs.readFileSync(txtFile, 'utf8').trim();
        bodyExt = 'TXT';
      }
    }
    if (body) {
      report.withBody += 1;
      report.perPlatformBody[platform] = (report.perPlatformBody[platform] || 0) + 1;
    } else { report.indexOnly += 1; report.bodyMissing.push(key); }

    let coverBytes = 0;
    let coverFile = null; // { name, data | linkFrom }：封面就是这条素材的原图，进它自己的素材目录
    const safeKey = row.videoId.replace(/[^\w-]/g, '_');
    const localCover = coverByKey.get(key);
    if (localCover) {
      const ext = magicExt(fs.readFileSync(localCover).subarray(0, 16));
      coverBytes = fs.statSync(localCover).size;
      coverFile = { name: 'cover-' + safeKey + ext, linkFrom: localCover };
      report.coverLocal += 1;
    } else if (row.coverUrl && !noDownload) {
      if (dryRun) {
        coverFile = { name: 'cover-' + safeKey };
        report.coverWouldDownload = (report.coverWouldDownload || 0) + 1;
      } else {
        try {
          const buf = await downloader(row.coverUrl, PLATFORM_REFERER[platform] || '');
          coverFile = { name: 'cover-' + safeKey + magicExt(buf.subarray(0, 16)), data: buf };
          coverBytes = buf.length;
          report.coverDownloaded += 1;
        } catch (err) {
          report.coverFailed.push({ key, error: String(err.message || err) });
          report.coverMissing += 1;
        }
      }
    } else {
      report.coverMissing += 1;
    }

    if (dryRun) { report.imported += 1; continue; }

    const id = nextAssetId(libraryDir, maxAssetNumber(db));
    const files = coverFile ? [coverFile] : [];
    const created = dateOf(row.uploadedAt) || dateOf(row.downloadedAt) || localIso(now);
    const noteParts = [
      row.summary ? row.summary.slice(0, 300) : '',
      row.status ? '抓取状态 ' + row.status : '',
      row.wikiUrl ? '知识库 ' + row.wikiUrl : ''
    ].filter(Boolean);
    const desc = noteParts.join(' · ');
    const origin = {
      system: 'bili', id: key, platform, path: itemRelDir(id),
      file: coverFile ? coverFile.name : null,
      files: files.map((f) => f.name),
      thumbs: files.map((f) => f.name),
      missing: false
    };
    const meta = {
      id,
      title: shortTitle(row.title),
      type: 'doc',
      collection: COLLECTION,
      tags: tags.slice(0, 40),
      ext: bodyExt || 'LINK',
      publishedAt: dateOf(row.uploadedAt),
      author: row.uploader || '',
      source: row.sourceUrl || '来源不明',
      credit: row.uploader ? row.uploader + ' · ' + label : label,
      license: '版权归原作者，个人检索用',
      status: body ? 'ready' : 'index-only',
      frames: files.map((_, i) => i),
      origin,
      importBatch: batchId,
      createdAt: created,
      updatedAt: created
    };
    // 一素材一目录：封面（原图）与正文都进这条素材自己的目录（ADR 0028）
    createItem(libraryDir, id, { meta, texts: { body: body || '', desc }, files });

    pending.push({
      id,
      title: meta.title,
      type: 'doc',
      collection: COLLECTION,
      tags: meta.tags,
      ext: meta.ext,
      dims: '—',
      bytes: coverBytes + (body ? Buffer.byteLength(body) : 0),
      createdAt: created,
      updatedAt: created,
      publishedAt: meta.publishedAt,
      lastUsed: null,
      shotAt: null,
      author: meta.author,
      uses: 0,
      favorite: false,
      status: meta.status,
      version: 'v1',
      pages: null,
      duration: null,
      desc,
      source: meta.source,
      prompt: null,
      credit: meta.credit,
      license: meta.license,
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
    });
    report.imported += 1;
    if (pending.length >= 200) flush();
  }

  flush();
  db.close();

  if (reportDir && !dryRun) {
    fs.mkdirSync(reportDir, { recursive: true });
    report.reportFile = path.join(reportDir, 'bili-import-' + localIso(now).slice(0, 10) + '.json');
    fs.writeFileSync(report.reportFile, JSON.stringify(report, null, 2));
  }
  return report;
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isMain) {
  const args = process.argv.slice(2);
  if (!process.env.BILI_ROOT) {
    console.error('没有配置采集产物目录。用法：\n  BILI_ROOT=<bilibili-subtitle-fetch 目录> node tools/import-bili.mjs [--dry-run] [--no-download]');
    process.exit(1);
  }
  const report = await importBili({
    srcRoot: process.env.BILI_ROOT,
    libraryDir: process.env.LIB_DIR || path.join(repoRoot, 'library'),
    dryRun: args.includes('--dry-run'),
    noDownload: args.includes('--no-download'),
    reportDir: path.join(repoRoot, 'reports')
  });
  console.log(JSON.stringify({
    rows: report.rows, imported: report.imported, skippedDup: report.skippedDup,
    publishedBackfill: report.publishedBackfill,
    withBody: report.withBody, indexOnly: report.indexOnly,
    coverLocal: report.coverLocal, coverDownloaded: report.coverDownloaded,
    coverMissing: report.coverMissing, coverFailed: report.coverFailed.length,
    perPlatform: report.perPlatform, perPlatformBody: report.perPlatformBody, reportFile: report.reportFile
  }, null, 2));
}
