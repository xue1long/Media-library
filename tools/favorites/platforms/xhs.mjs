// 小红书平台描述：URL 怎么拼、来源怎么记、详情页怎么开。
// 采集器在 collect/xhs.py（浏览器），这里只描述「入库侧」需要知道的平台差异。
import { loadCookieHeader, fetchNotePage } from '../lib.mjs';

const BASE = 'https://www.xiaohongshu.com';

/** 带 token 的笔记地址；token 缺了就退回专辑内页（登录浏览器里仍可打开）。 */
function sourceUrl(note, boardId) {
  if (note.token) {
    return BASE + '/explore/' + note.noteId + '?xsec_token=' + encodeURIComponent(note.token) + '&xsec_source=pc_user&source=web_board_page';
  }
  return stableUrl(note, boardId);
}

/** 不会过期的专辑内页链接；token 数周就失效，这个兜底。 */
function stableUrl(note, boardId) {
  return boardId ? BASE + '/board/' + boardId + '/' + note.noteId : BASE + '/explore/' + note.noteId;
}

/** 简介和发布时间只在详情页有，所以要逐篇开页；被风控会抛 blocked。 */
function makeDetailFetcher({ cookieFile } = {}) {
  const cookieHeader = loadCookieHeader(cookieFile);
  return (note) => fetchNotePage(sourceUrl(note, ''), note.noteId, cookieHeader);
}

export const xhs = {
  id: 'xiaohongshu',
  label: '小红书',
  system: 'xhs-board',
  snapshotPrefix: 'xhs-board',
  gallerySubdir: 'xiaohongshu',
  referer: 'https://www.xiaohongshu.com/',
  sourceUrl,
  stableUrl,
  makeDetailFetcher,
  /** 这个平台没有独立的快照产物，必须跑浏览器采集器。 */
  snapshotFromLocal: null
};
