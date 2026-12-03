// 缩略图是派生值：优先复用来源自带的缩略图（Eagle 的 _thumbnail.png、提示词生图集仓库里的 thumbs/），
// 缺的按需用 sharp 生成 WebP 缓存到 library/thumbs/<id>#<frame>.webp。
// shortcut: 视频不做首帧抽取（不给 350 个视频引 ffmpeg），thumb='video' 由 UI 显示播放角标；
// 确需视频封面时再引入 ffmpeg。
import fs from 'node:fs';
import path from 'node:path';
import { writeAsset } from './db.mjs';

let sharpPromise = null;
function loadSharp() {
  if (!sharpPromise) {
    sharpPromise = import('sharp')
      .then((m) => m.default)
      .catch(() => null); // sharp 是可选的：装不上就只服务来源自带的缩略图
  }
  return sharpPromise;
}

export function generatedThumbPath(libraryDir, id, frame = 0) {
  // 新布局：缩略图跟着素材走，放在它的素材目录里（ADR 0028）。老布局仍落 thumbs/。
  const dir = path.join(libraryDir, 'items', id);
  if (fs.existsSync(dir)) {
    return path.join(dir, frame === 0 ? 'thumb.webp' : 'thumb.' + String(frame).padStart(3, '0') + '.webp');
  }
  return path.join(libraryDir, 'thumbs', id + '#' + frame + '.webp');
}

/** 某一帧的原始文件路径（多图素材的帧、Eagle 的单文件、种子素材的 src）。 */
export function originalFile(asset, root, frame = 0) {
  if (!asset) return null;
  const origin = asset.origin || {};
  const index = Math.max(0, Math.floor(Number(frame) || 0));
  const listed = Array.isArray(origin.files) ? origin.files[index] : null;
  if (listed && origin.path) return path.join(origin.path, listed);
  if (index === 0 && origin.file && origin.path) return path.join(origin.path, origin.file);
  if (asset.src) return path.join(root, asset.src);
  return null;
}

function sourceThumb(asset, frame) {
  const origin = asset.origin || {};
  const list = Array.isArray(origin.thumbs) ? origin.thumbs : null;
  if (list && list[frame] && origin.path) return path.join(origin.path, list[frame]);
  if (frame === 0 && origin.thumb && origin.path) return path.join(origin.path, origin.thumb);
  return null;
}

/** 返回 { file, source }，或 null 表示"这个素材的这一帧没有可用的缩略图"。 */
export async function thumbFile(db, asset, libraryDir, root, frame = 0) {
  if (!asset) return null;
  const index = Math.max(0, Math.floor(Number(frame) || 0));
  if (asset.src && index === 0) return null; // 种子里的真实图片直接由静态路径服务

  const fromSource = sourceThumb(asset, index);
  if (fromSource && fs.existsSync(fromSource)) return { file: fromSource, source: 'source' };

  const original = originalFile(asset, root, index);
  if (!original || !fs.existsSync(original)) return null;
  if (asset.type === 'video') return null;

  const cached = generatedThumbPath(libraryDir, asset.id, index);
  if (fs.existsSync(cached)) return { file: cached, source: 'generated' };

  const sharp = await loadSharp();
  if (!sharp) return null;
  try {
    const tmp = cached + '.tmp';
    await sharp(original, { failOn: 'none' })
      .rotate()
      .resize(512, 512, { fit: 'inside', withoutEnlargement: true })
      .webp({ quality: 80 })
      .toFile(tmp);
    fs.renameSync(tmp, cached); // 原子替换（I9）
    if (index === 0 && asset.thumb !== 'ready') writeAsset(db, asset.id, { thumb: 'ready' });
    return { file: cached, source: 'generated' };
  } catch {
    fs.rmSync(cached + '.tmp', { force: true });
    if (index === 0 && asset.thumb !== 'failed') writeAsset(db, asset.id, { thumb: 'failed' });
    return null;
  }
}

export function purgeThumbs(libraryDir, asset) {
  if (!asset) return;
  const dir = path.join(libraryDir, 'thumbs');
  const prefix = asset.id + '#';
  try {
    for (const name of fs.readdirSync(dir)) {
      if (name.startsWith(prefix)) fs.rmSync(path.join(dir, name), { force: true });
    }
  } catch {}
  const origin = asset.origin || {};
  if (origin.system === 'upload' && origin.path) fs.rmSync(origin.path, { recursive: true, force: true });
  // 已本地化的多帧素材：删掉该素材引用的帧文件，但只在库内删（外面的一律不碰）。
  const inside = path.resolve(libraryDir) + path.sep;
  const base = origin.path ? path.resolve(origin.path) + path.sep : '';
  if (base.startsWith(inside)) {
    for (const rel of [...(origin.files || []), ...(origin.thumbs || [])]) {
      if (rel) fs.rmSync(path.join(base, rel), { force: true });
    }
  }
}
