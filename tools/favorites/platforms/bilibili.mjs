// B站平台描述 + 采集：收藏夹接口是公开 JSON（无需登录、无需签名），所以这是三个平台里
// 唯一「纯 Node 拿全量」的一路——不起浏览器、不开详情页。
//
//   GET /x/v3/fav/folder/created/list-all?up_mid=<mid>      收藏夹清单（查 fid 用）
//   GET /x/v3/fav/resource/list?media_id=<fid>&pn=&ps=20    收藏内容（含 title/intro/cover/pubtime）
import { loadCookieHeader } from '../cookies.mjs';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const API = 'https://api.bilibili.com';
const BASE = 'https://www.bilibili.com';
const PAGE_SIZE = 20;
const MAX_PAGES = 200;

/** 风控码：撞上了就停，别继续把惩罚窗口续长。 */
const RATE_LIMIT_CODES = new Set([-412, -509, -799, -352]);

function isoOf(seconds) {
  const value = Number(seconds) || 0;
  if (!value) return '';
  const d = new Date(value * 1000);
  const p = (n) => String(n).padStart(2, '0');
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) +
    'T' + p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds());
}

function noteUrl(note) {
  return BASE + '/video/' + note.noteId;
}

async function defaultFetchPage(fid, pn) {
  const url = API + '/x/v3/fav/resource/list?media_id=' + encodeURIComponent(fid) + '&pn=' + pn + '&ps=' + PAGE_SIZE + '&platform=web';
  const res = await fetch(url, {
    headers: { 'User-Agent': UA, Referer: BASE + '/', Accept: 'application/json' },
    signal: AbortSignal.timeout(20000)
  });
  if (!res.ok) throw new Error('HTTP ' + res.status);
  const payload = await res.json();
  if (payload.code !== 0) throw new Error('code ' + payload.code + '：' + (payload.message || ''));
  return payload.data;
}

/** 一条收藏记录 → 快照里的一条笔记；失效条目（attr 非 0）直接丢掉。 */
export function noteFromMedia(media) {
  const bvid = String(media.bvid || media.bv_id || '');
  if (!bvid) return null;
  if (media.attr && Number(media.attr) !== 0) return null;
  const counts = media.cnt_info || {};
  return {
    note_id: bvid,
    xsec_token: '',
    title: String(media.title || ''),
    author: String((media.upper && media.upper.name) || ''),
    is_video: true,
    cover: String(media.cover || ''),
    likes: String(counts.thumb_up || counts.like || ''),
    collects: String(counts.collect || ''),
    published_at: isoOf(media.pubtime || media.ctime),
    // 收藏夹接口自带简介，不用再开详情页。
    body: String(media.intro || '')
  };
}

/** 翻页拉完一个收藏夹，合成快照。fetchPage 可注入（测试用）。 */
export async function collectAlbum(album, { fetchPage = defaultFetchPage } = {}) {
  const fid = String(album.source || '');
  const notes = [];
  const seen = new Set();
  let info = {};
  let pn = 1;
  let hasMore = true;
  while (hasMore && pn <= MAX_PAGES) {
    const data = await fetchPage(fid, pn);
    if (!data) break;
    info = data.info || info;
    for (const media of data.medias || []) {
      const note = noteFromMedia(media);
      if (note && !seen.has(note.note_id)) { seen.add(note.note_id); notes.push(note); }
    }
    hasMore = !!data.has_more && (data.medias || []).length > 0;
    pn += 1;
  }
  if (!notes.length) return null;
  return {
    capturedAt: isoOf(Date.now() / 1000),
    board: {
      id: fid,
      title: String(info.title || album.name || ''),
      noteCount: Number(info.media_count || notes.length) || notes.length,
      hasMore: false
    },
    notes
  };
}

/* ---------------- AI 字幕 ---------------- */

/** 字幕 JSON（{body:[{from,to,content}]}）→ 纯文本：一句一行，去掉时间轴。 */
export function parseSubtitleJson(payload) {
  const segments = (payload && payload.body) || [];
  const lines = [];
  for (const seg of segments) {
    const text = String((seg && seg.content) || '').trim();
    if (text) lines.push(text);
  }
  return lines.join('\n');
}

/** 多条字幕里挑一条中文的：AI 字幕优先，其次 zh 系，最后退回第一条。 */
export function pickSubtitle(items) {
  const list = Array.isArray(items) ? items.filter((s) => s && s.subtitle_url) : [];
  if (!list.length) return null;
  const rank = (s) => {
    const lan = String(s.lan || '');
    if (s.ai_type !== undefined && lan === 'ai-zh') return 0;
    if (lan === 'ai-zh') return 1;
    if (/^zh/.test(lan)) return 2;
    return 3;
  };
  return [...list].sort((a, b) => rank(a) - rank(b))[0];
}

async function defaultJson(url, cookieHeader) {
  const headers = { 'User-Agent': UA, Referer: BASE + '/', Accept: 'application/json' };
  if (cookieHeader) headers.Cookie = cookieHeader;
  const res = await fetch(url, { headers, signal: AbortSignal.timeout(20000) });
  if (!res.ok) throw new Error('HTTP ' + res.status);
  const payload = await res.json();
  // 字幕 JSON（aisubtitle.hdslb.com）是裸的 {body:[...]}，没有 code 字段，别按接口的规矩要求它。
  if (payload.code === undefined) return payload;
  if (payload.code !== 0) {
    if (RATE_LIMIT_CODES.has(payload.code)) throw new Error('blocked ' + payload.code + '：' + (payload.message || ''));
    throw new Error('code ' + payload.code + '：' + (payload.message || ''));
  }
  return payload;
}

/**
 * 取一条视频的 AI 字幕原文。三步：view 拿 cid → player/v2 拿字幕清单 → 下字幕 JSON。
 * 匿名也能走完前两步，但字幕清单会是空的（allow_submit:false），所以必须带 SESSDATA。
 * 返回 { state: 'ok'|'none'|'login-required', text, lan }。
 */
export async function fetchSubtitle(bvid, { cookieHeader = '', json = defaultJson } = {}) {
  const view = await json(API + '/x/web-interface/view?bvid=' + encodeURIComponent(bvid), cookieHeader);
  const cid = view.data && view.data.cid;
  if (!cid) return { state: 'none', text: '', lan: '' };
  const player = await json(API + '/x/player/v2?bvid=' + encodeURIComponent(bvid) + '&cid=' + cid, cookieHeader);
  const subtitle = (player.data && player.data.subtitle) || {};
  const picked = pickSubtitle(subtitle.subtitles);
  if (!picked) return { state: cookieHeader ? 'none' : 'login-required', text: '', lan: '' };
  const url = picked.subtitle_url.startsWith('//') ? 'https:' + picked.subtitle_url : picked.subtitle_url;
  const payload = await json(url, cookieHeader);
  // 字幕 JSON 走的是同一个包装：code/data 也可能直接是裸 {body:[...]}。
  const text = parseSubtitleJson(payload.data && payload.data.body ? payload.data : payload);
  return { state: text ? 'ok' : 'none', text, lan: String(picked.lan || '') };
}

/** 字幕抓取器：带上 cookie、跳着取，失败按 blocked 抛出。 */
export function makeSubtitleFetcher({ cookieFile, cookieHeader = '', json = defaultJson } = {}) {
  const header = cookieHeader || (cookieFile ? loadCookieHeader(cookieFile, 'bilibili.com') : '');
  if (!header) return null;
  return (note) => fetchSubtitle(note.noteId, { cookieHeader: header, json });
}

export const bilibili = {  id: 'bilibili',
  label: 'B站',
  system: 'bili-fav',
  snapshotPrefix: 'bili-fav',
  gallerySubdir: 'bilibili',
  referer: 'https://www.bilibili.com/',
  sourceUrl: noteUrl,
  stableUrl: noteUrl,
  /** 列表里就带简介（intro），没有详情页要开。 */
  makeDetailFetcher: () => null,
  /** 字幕要登录态：没有 cookie 时返回 null，同步器就会跳过字幕这一步。 */
  makeSubtitleFetcher,
  snapshotFromLocal: null,
  collectAlbum
};
