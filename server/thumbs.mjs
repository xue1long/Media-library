// 缩略图是派生值：Eagle 已生成的直接复用它自己的 _thumbnail.png，
// 缺的按需用 sharp 生成 WebP 缓存到 library/thumbs/<id>.webp。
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
      .catch(() => null); // sharp 是可选的：装不上就只服务 Eagle 自带缩略图
  }
  return sharpPromise;
}

export function generatedThumbPath(libraryDir, id) {
  return path.join(libraryDir, 'thumbs', id + '.webp');
}

/** 返回 { file, source }，或 null 表示"这个素材没有可用的缩略图"。 */
export async function thumbFile(db, asset, libraryDir) {
  if (!asset) return null;
  if (asset.src) return null; // 种子里的真实图片直接由静态路径服务
  const origin = asset.origin || {};

  if (origin.thumb && origin.path) {
    const file = path.join(origin.path, origin.thumb);
    if (fs.existsSync(file)) return { file, source: 'eagle' };
  }
  if (asset.type === 'video') return null;

  const cached = generatedThumbPath(libraryDir, asset.id);
  if (fs.existsSync(cached)) return { file: cached, source: 'generated' };

  const original = origin.file && origin.path ? path.join(origin.path, origin.file) : null;
  if (!original || !fs.existsSync(original)) return null;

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
    if (asset.thumb !== 'ready') writeAsset(db, asset.id, { thumb: 'ready' });
    return { file: cached, source: 'generated' };
  } catch {
    fs.rmSync(cached + '.tmp', { force: true });
    if (asset.thumb !== 'failed') writeAsset(db, asset.id, { thumb: 'failed' });
    return null;
  }
}

export function purgeThumbs(libraryDir, asset) {
  if (!asset) return;
  fs.rmSync(generatedThumbPath(libraryDir, asset.id), { force: true });
  const origin = asset.origin || {};
  if (origin.system === 'upload' && origin.path) fs.rmSync(origin.path, { recursive: true, force: true });
}
