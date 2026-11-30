// 抖音平台描述 + 快照适配：把采集仓库（bilibili-subtitle-fetch）的
// data/douyin_favorites.json 转成工具统一的快照契约。
//
// 抖音比小红书省事：收藏列表一次给全（desc 简介、create_time、封面、点赞、图文/视频），
// 所以**不需要开详情页、不需要 token、不会撞验证码**。
import fs from 'node:fs';

const BASE = 'https://www.douyin.com';

function noteUrl(note) {
  return BASE + (note.isVideo ? '/video/' : '/note/') + note.noteId;
}

/** 抖音列表里的 desc 是「首行标题 + 话题标签」的整段文案；标题取首行，正文留全文。 */
function titleOf(desc, max = 40) {
  const firstLine = String(desc || '').split(/\r?\n/).find((line) => line.trim()) || '';
  const clean = firstLine.replace(/\s+/g, ' ').trim();
  return clean.length > max ? clean.slice(0, max) + '…' : clean;
}

function isoOf(seconds) {
  const value = Number(seconds) || 0;
  if (!value) return '';
  const d = new Date(value * 1000);
  const p = (n) => String(n).padStart(2, '0');
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) +
    'T' + p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds());
}

/** 一个收藏夹（folder）→ 一份快照。folderName 不匹配时返回 null。 */
export function snapshotFromFavorites(file, folderName) {
  const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  const folders = raw.folders || {};
  const folder = folders[folderName];
  if (!folder) return null;
  const items = Array.isArray(folder) ? folder : folder.items || [];
  const notes = [];
  for (const item of items) {
    const noteId = String(item.aweme_id || item.awemeId || '');
    if (!noteId) continue;
    notes.push({
      note_id: noteId,
      xsec_token: '',
      title: titleOf(item.desc),
      author: String(item.author || ''),
      is_video: item.is_image === undefined ? !item.isVideo : !item.is_image,
      cover: String(item.cover_url || item.cover || ''),
      likes: String(item.digg_count ?? item.likes ?? ''),
      collects: '',
      published_at: isoOf(item.create_time || item.createTime),
      // 抖音的「简介」就在列表里，直接当正文；不用开详情页。
      body: String(item.desc || '')
    });
  }
  return {
    capturedAt: String(raw.collected_at || '').slice(0, 19),
    board: { id: folderName, title: folderName, noteCount: Number(folder.total || notes.length) || notes.length, hasMore: false },
    notes
  };
}

export const douyin = {
  id: 'douyin',
  label: '抖音',
  system: 'douyin-fav',
  snapshotPrefix: 'douyin-fav',
  gallerySubdir: 'douyin',
  referer: 'https://www.douyin.com/',
  sourceUrl: noteUrl,
  stableUrl: noteUrl,
  /** 列表里就有简介，没有详情页可开。 */
  makeDetailFetcher: () => null,
  snapshotFromLocal: snapshotFromFavorites
};
