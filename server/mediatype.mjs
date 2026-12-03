// 扩展名 → 素材类型。上传（api.mjs）与重建索引（tools/reindex.mjs）共用这一份判定，别各写一份。
export function typeFromExt(ext) {
  const e = String(ext || '').toLowerCase();
  if (['mp4', 'mov', 'webm', 'm4v', 'avi', 'mkv'].includes(e)) return 'video';
  if (['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'avif', 'tif', 'tiff', 'svg', 'heic'].includes(e)) return 'image';
  return 'doc';
}
