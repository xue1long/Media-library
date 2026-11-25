// 扫描 Eagle 库：只读，绝不写 E:\学龙.library（存储方案 D5）。
// 判重键是 origin.id；重扫只更新人没改过的字段（dirty 之外的）。
import fs from 'node:fs';
import path from 'node:path';
import { insertAsset, nextId, scanWrite, metaSet, transaction, localIso, ensureCollection } from './db.mjs';

const VIDEO_EXT = new Set(['mp4', 'mov', 'webm', 'm4v', 'avi', 'mkv']);
const IMAGE_EXT = new Set(['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'avif', 'tif', 'tiff', 'svg', 'heic']);

function iso(ms) {
  if (!ms || typeof ms !== 'number') return null;
  return localIso(new Date(ms));
}

function hms(ms) {
  if (!ms || typeof ms !== 'number') return null;
  const total = Math.round(ms > 10000 ? ms / 1000 : ms);
  const m = Math.floor(total / 60);
  const s = total % 60;
  return String(m).padStart(2, '0') + ':' + String(s).padStart(2, '0');
}

function typeOf(ext) {
  if (VIDEO_EXT.has(ext)) return 'video';
  if (IMAGE_EXT.has(ext)) return 'image';
  return 'doc';
}

// 八档色系（素材本地存储方案第 8 节）：粗分类，不是主色声明。
export function colourOfRgb(rgb) {
  if (!Array.isArray(rgb) || rgb.length < 3) return null;
  const [r, g, b] = rgb.map((v) => v / 255);
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  const d = max - min;
  const s = d === 0 ? 0 : d / (1 - Math.abs(2 * l - 1));
  if (s < 0.12) return l >= 0.75 ? 'sand' : 'ink';
  let h;
  if (max === r) h = ((g - b) / d) % 6;
  else if (max === g) h = (b - r) / d + 2;
  else h = (r - g) / d + 4;
  h *= 60;
  if (h < 0) h += 360;
  if (h >= 340 || h < 20) return 'clay';
  if (h < 45) return 'amber';
  if (h < 75) return 'sand';
  if (h < 160) return 'sage';
  if (h < 200) return 'teal';
  if (h < 250) return 'steel';
  return 'plum';
}

function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}

/** Eagle 条目 → 本库字段（字段映射见 素材本地存储方案 6.2）。 */
function mapItem(item, dirPath, files, folderCollection) {
  const ext = String(item.ext || '').toLowerCase();
  const type = typeOf(ext);
  const thumbFile = files.find((f) => /_thumbnail\.(png|jpe?g|webp)$/i.test(f)) || null;
  const original = files.find((f) => f !== 'metadata.json' && f !== thumbFile) || null;
  const folderId = Array.isArray(item.folders) && item.folders.length ? item.folders[0] : null;
  const w = Number(item.width) || 0;
  const h = Number(item.height) || 0;
  const lastModified = item.lastModified || item.modificationTime || item.mtime || item.btime || Date.now();
  return {
    title: String(item.name || '(未命名)').slice(0, 200),
    type,
    collection: (folderId && folderCollection.get(folderId)) || '',
    tags: Array.isArray(item.tags) ? item.tags.filter((t) => typeof t === 'string') : [],
    ext: ext.toUpperCase(),
    dims: w && h ? w + ' × ' + h : type === 'doc' ? 'A4' : '—',
    width: w || null,
    height: h || null,
    bytes: Number(item.size) || 0,
    createdAt: iso(item.btime) || iso(lastModified),
    updatedAt: iso(lastModified),
    shotAt: iso(item.btime),
    desc: item.annotation || '',
    source: item.url || '来源不明',
    duration: type === 'video' ? hms(Number(item.duration) || 0) : null,
    colour: colourOfRgb(item.palettes && item.palettes[0] && item.palettes[0].color),
    thumb: type === 'video' ? 'video' : thumbFile ? 'ready' : 'none',
    origin: {
      system: 'eagle',
      id: item.id,
      path: dirPath,
      file: original,
      thumb: thumbFile,
      missing: false,
      changed: false
    }
  };
}

const SCAN_FIELDS = ['title', 'type', 'collection', 'tags', 'ext', 'dims', 'width', 'height',
  'bytes', 'createdAt', 'updatedAt', 'shotAt', 'desc', 'source', 'duration', 'colour', 'thumb'];

export async function scanEagle(db, eagleDir) {
  const started = Date.now();
  const imagesDir = path.join(eagleDir, 'images');
  if (!fs.existsSync(imagesDir)) throw new Error('找不到 Eagle 库的 images/ 目录：' + imagesDir);

  const lib = readJson(path.join(eagleDir, 'metadata.json'), { folders: [] });
  // 集合按 Eagle 文件夹 id 认领：重命名过的集合不会被下一次扫描改回去。
  const folderCollection = new Map();
  for (const folder of lib.folders || []) {
    if (!folder || !folder.id) continue;
    folderCollection.set(folder.id, ensureCollection(db, folder.name, folder.id));
  }

  const dirs = fs.readdirSync(imagesDir, { withFileTypes: true }).filter((e) => e.isDirectory());
  const existing = new Map();
  for (const row of db.prepare("SELECT id, origin, dirty, title, collection, tags, desc, source, bytes, colour, thumb, updatedAt FROM assets WHERE origin LIKE '%\"eagle\"%'").all()) {
    let origin = {};
    try { origin = JSON.parse(row.origin); } catch {}
    if (origin.system === 'eagle' && origin.id) {
      existing.set(origin.id, {
        id: row.id,
        origin,
        dirty: new Set(JSON.parse(row.dirty || '[]')),
        fields: row
      });
    }
  }

  const stateStmt = db.prepare('SELECT lastModified FROM scan_state WHERE eagleId = ?');
  const stateWrite = db.prepare('INSERT INTO scan_state (eagleId, lastModified) VALUES (?, ?) ON CONFLICT(eagleId) DO UPDATE SET lastModified = excluded.lastModified');

  const report = { scanned: 0, added: 0, updated: 0, unchanged: 0, skippedDeleted: 0, missing: 0, noThumb: 0, dirtyKept: 0, changedInSource: 0 };
  const seen = new Set();
  const missingAt = localIso();

  const batch = [];
  for (const dirent of dirs) {
    batch.push(dirent);
    if (batch.length >= 200) { flush(batch); batch.length = 0; }
  }
  flush(batch);

  // 来源消失的条目标记失效，不删（I6：删除只有用户手动一个入口）。
  transaction(db, () => {
    for (const [eagleId, rec] of existing) {
      if (seen.has(eagleId)) continue;
      if (rec.origin.missing) continue;
      scanWrite(db, rec.id, { origin: { ...rec.origin, missing: true, missingAt } });
      report.missing += 1;
    }
  });

  metaSet(db, 'lastScanAt', missingAt);
  report.ms = Date.now() - started;
  return report;

  function flush(list) {
    transaction(db, () => {
      for (const dirent of list) {
        const dirPath = path.join(imagesDir, dirent.name);
        const metaFile = path.join(dirPath, 'metadata.json');
        if (!fs.existsSync(metaFile)) continue;
        const item = readJson(metaFile, null);
        if (!item || !item.id) continue;
        report.scanned += 1;
        if (item.isDeleted) { report.skippedDeleted += 1; continue; }

        const lastModified = item.lastModified || item.modificationTime || item.mtime || item.btime || 0;
        const prev = existing.get(item.id);
        const prevState = stateStmt.get(item.id);
        if (prev && prevState && Number(prevState.lastModified) === Number(lastModified)) {
          seen.add(item.id);
          if (prev.origin.missing) {
            scanWrite(db, prev.id, { origin: { ...prev.origin, missing: false, missingAt: null } });
          }
          report.unchanged += 1;
          continue;
        }

        const files = fs.readdirSync(dirPath);
        const mapped = mapItem(item, dirPath, files, folderCollection);
        if (!mapped.origin.thumb) report.noThumb += 1;
        seen.add(item.id);

        if (!prev) {
          const id = nextId(db);
          insertAsset(db, {
            id,
            ...mapped,
            lastUsed: null,
            author: '',
            uses: 0,
            favorite: false,
            status: 'ready',
            version: 'v1',
            pages: null,
            art: null,
            frames: [],
            src: null,
            importBatch: 'eagle-' + missingAt,
            dirty: [],
            deletedAt: null,
            schemaVersion: 1
          });
          report.added += 1;
        } else {
          const patch = {};
          let keptDirty = false;
          for (const field of SCAN_FIELDS) {
            const next = mapped[field];
            const now = prev.fields[field];
            const same = JSON.stringify(next) === JSON.stringify(now);
            if (same) continue;
            if (prev.dirty.has(field)) {
              // 人改过：不复写，只标记"来源也变了"。
              report.dirtyKept += 1;
              keptDirty = true;
              continue;
            }
            patch[field] = next;
          }
          if (keptDirty) report.changedInSource += 1;
          patch.origin = { ...mapped.origin, missing: false, changed: keptDirty };
          scanWrite(db, prev.id, patch);
          report.updated += 1;
        }
        stateWrite.run(item.id, Number(lastModified));
      }
    });
  }
}
