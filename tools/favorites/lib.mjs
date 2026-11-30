// 小红书页面的公共解析：cookie 罐、SSR 状态、笔记页字段、风控判据。
// 两个消费者：tools/fetch-xhs-dates.mjs（只取发布时间）、tools/favorites/sync.mjs（取全套元数据）。
import { loadCookieHeader } from './cookies.mjs';

export { loadCookieHeader };


// 小红书按手机页给内容，桌面页一律跳登录。
export const MOBILE_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** 页面的 SSR 状态里有 undefined 字面量，不是严格 JSON；只替换值位置的 undefined。 */
export function parseInitialState(html) {
  const at = html.indexOf('__INITIAL_STATE__');
  if (at < 0) return null;
  const end = html.indexOf('</script>', at);
  if (end < 0) return null;
  const raw = html.slice(html.indexOf('=', at) + 1, end).trim().replace(/([:,\[])\s*undefined\b/g, '$1null');
  try { return JSON.parse(raw); } catch { return null; }
}

/** 风控页判据：跳登录、/404/sec、xhs_sec_server 都算被拦，区别于「笔记已删」的真 404。 */
export function isBlocked(url) {
  return /\/login|\/website-login/.test(url) || /\/404\/sec|source=xhs_sec_server/.test(url);
}

/**
 * 从笔记页 HTML 取字段。noteData.data 有时是对象、有时是字符串；不同版本还能落进 noteDetailMap。
 * 返回 { noteId, time(毫秒), title, type, desc, tags[], likes, collects }；取不到返回 null。
 */
export function parseNotePage(html, expectedId = '') {
  const state = parseInitialState(html);
  if (!state) return null;
  let data = state.noteData && state.noteData.data;
  if (typeof data === 'string') {
    try { data = JSON.parse(data); } catch { return null; }
  }
  if (!data || typeof data !== 'object') return null;
  let note = data.noteData;
  if (!note && data.noteDetailMap && typeof data.noteDetailMap === 'object') {
    note = Object.values(data.noteDetailMap)[0];
    if (note && note.note) note = note.note;
  }
  if (!note || !note.time) return null;
  const noteId = note.noteId || note.note_id || '';
  if (expectedId && noteId && noteId !== expectedId) return { mismatch: noteId };
  const info = note.interactInfo || note.interact_info || {};
  return {
    noteId,
    time: Number(note.time),
    title: note.title || '',
    type: note.type || '',
    desc: note.desc || '',
    tags: Array.isArray(note.tagList) ? note.tagList.map((t) => (t && t.name) || '').filter(Boolean) : [],
    likes: String(info.likedCount || info.liked_count || ''),
    collects: String(info.collectedCount || info.collected_count || '')
  };
}

/** 收藏夹内页形如 /board/<boardId>/<noteId>，同一篇笔记换成 /explore 才出 SSR 数据。 */
export function normalizeNoteUrl(url) {
  const m = /^(https:\/\/www\.xiaohongshu\.com)\/board\/[^/?]+\/([^/?]+)(\?.*)?$/.exec(url);
  return m ? m[1] + '/explore/' + m[2] + (m[3] || '') : url;
}

/** 带 token 的笔记地址；token 拿不到就退回收藏夹内页（登录浏览器里仍可打开）。 */
export function noteUrl(noteId, token, boardId = '') {
  if (token) {
    return 'https://www.xiaohongshu.com/explore/' + noteId + '?xsec_token=' + encodeURIComponent(token) + '&xsec_source=pc_user&source=web_board_page';
  }
  return boardId
    ? 'https://www.xiaohongshu.com/board/' + boardId + '/' + noteId
    : 'https://www.xiaohongshu.com/explore/' + noteId;
}

/** 用一个 cookie 罐拉笔记页并解析；被拦就抛 blocked，别重试同一页。 */
export async function fetchNotePage(url, expectedId, cookieHeader, { timeout = 20000 } = {}) {
  const headers = { 'User-Agent': MOBILE_UA, Accept: 'text/html', Referer: 'https://www.xiaohongshu.com/' };
  if (cookieHeader) headers.Cookie = cookieHeader;
  const res = await fetch(url, { headers, redirect: 'follow', signal: AbortSignal.timeout(timeout) });
  if (isBlocked(res.url)) throw new Error('blocked ' + new URL(res.url).pathname);
  const html = await res.text();
  const note = parseNotePage(html, expectedId);
  if (note && note.mismatch) throw new Error('页面返回了别的笔记 ' + note.mismatch);
  if (!note) throw new Error('页面没有笔记数据（' + res.status + '）');
  return note;
}
