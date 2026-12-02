// B站平台描述 + 采集：收藏夹接口是公开 JSON（无需登录、无需签名），所以这是三个平台里
// 唯一「纯 Node 拿全量」的一路——不起浏览器、不开详情页。
//
//   GET /x/v3/fav/folder/created/list-all?up_mid=<mid>      收藏夹清单（查 fid 用）
//   GET /x/v3/fav/resource/list?media_id=<fid>&pn=&ps=20    收藏内容（含 title/intro/cover/pubtime）
import { createHash } from 'node:crypto';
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

/* ---------------- UP 主投稿列表（WBI 签名 + 登录态） ---------------- */

// WBI 混淆表的官方顺序；img_key+sub_key 按它重排后取前 32 位当混密钥。
const WBI_TAB = [46, 47, 18, 2, 53, 8, 23, 32, 15, 50, 10, 31, 58, 3, 45, 35, 27, 43, 5, 49, 33, 9, 42, 19, 29, 28, 14, 39, 12, 38, 41, 13, 37, 48, 7, 16, 24, 55, 40, 61, 26, 17, 0, 1, 60, 51, 30, 4, 22, 25, 54, 21, 56, 59, 6, 63, 57, 62, 11, 36, 20, 34, 44, 52];

/** 参数 + wts，按 key 排序后拼串，再和混密钥一起 md5 → w_rid。 */
export function signWbi(params, mixinKey, wts = Math.floor(Date.now() / 1000)) {
  const all = { ...params, wts };
  const query = Object.keys(all).sort()
    .map((k) => encodeURIComponent(k) + '=' + encodeURIComponent(String(all[k]).replace(/[!'()*]/g, '')))
    .join('&');
  const wRid = createHash('md5').update(query + mixinKey).digest('hex');
  return query + '&w_rid=' + wRid;
}

/** nav 里带 img_key / sub_key，匿名也能拿；混密钥缓存一小时（它不常变，但会变）。 */
export function mixinKeyOf(navPayload) {
  const img = String((navPayload.data && navPayload.data.wbi_img && navPayload.data.wbi_img.img_url) || '').split('/').pop().split('.')[0];
  const sub = String((navPayload.data && navPayload.data.wbi_img && navPayload.data.wbi_img.sub_url) || '').split('/').pop().split('.')[0];
  if (!img || !sub) return '';
  return WBI_TAB.map((i) => (img + sub)[i]).join('').slice(0, 32);
}

let keyCache = { key: '', at: 0 };

async function rawJson(url, cookieHeader) {
  const headers = { 'User-Agent': UA, Referer: BASE + '/', Accept: 'application/json' };
  if (cookieHeader) headers.Cookie = cookieHeader;
  const res = await fetch(url, { headers, signal: AbortSignal.timeout(20000) });
  if (!res.ok) throw new Error('HTTP ' + res.status);
  return res.json();
}

/** WBI 混密钥：nav 里取，缓存一小时（它不常变，但会变）。 */
async function mixinKey(cookieHeader, json) {
  if (!keyCache.key || Date.now() - keyCache.at > 3600 * 1000) {
    const key = mixinKeyOf(await json(API + '/x/web-interface/nav', cookieHeader));
    if (!key) throw new Error('nav 没有返回 WBI 密钥');
    keyCache = { key, at: Date.now() };
  }
  return keyCache.key;
}

/** 空间投稿的一条 → 快照契约的一条。简介（description）也在列表里，不用再进详情页。 */
export function noteFromSpace(video) {
  const bvid = String(video.bvid || '');
  if (!bvid) return null;
  return {
    note_id: bvid,
    xsec_token: '',
    title: String(video.title || ''),
    author: String(video.author || ''),
    is_video: true,
    cover: String(video.pic || ''),
    likes: '',
    collects: '',
    published_at: isoOf(video.created),
    body: String(video.description || '')
  };
}

/**
 * 拉一个 UP 主的投稿列表（按发布时间倒序翻页）。匿名一律 -352/412，必须带登录 cookie。
 * 返回 { notes, total, pages }；被风控时抛 blocked，由调用方决定停不停。
 */
export async function fetchSpaceVideos(mid, { cookieHeader = '', maxPages = 10, pageSize = 30, json = null } = {}) {
  const raw = json || rawJson;
  const key = await mixinKey(cookieHeader, raw);
  const notes = [];
  const seen = new Set();
  let total = 0;
  let pages = 0;
  for (let pn = 1; pn <= maxPages; pn += 1) {
    const query = signWbi({ mid: String(mid), ps: pageSize, pn, order: 'pubdate', platform: 'web' }, key);
    const payload = await defaultJson(API + '/x/space/wbi/arc/search?' + query, cookieHeader);
    const data = payload.data || {};
    const vlist = (data.list && data.list.vlist) || [];
    total = Number(data.page && data.page.count) || total;
    pages += 1;
    for (const video of vlist) {
      const note = noteFromSpace(video);
      if (note && !seen.has(note.note_id)) { seen.add(note.note_id); notes.push(note); }
    }
    if (!vlist.length || (total && notes.length >= total)) break;
  }
  return { notes, total, pages };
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
 * 取一条视频的 AI 字幕原文。三步：view 拿 cid → player 拿字幕清单 → 下字幕 JSON。
 * 匿名也能走完前两步，但字幕清单会是空的（allow_submit:false），所以必须带 SESSDATA。
 * 必须走 wbi 签名的 /x/player/wbi/v2：未签名的 /x/player/v2 会返回别条视频的字幕，
 * 同一请求连打都在「对/空/串片」之间抖（判据见 bilibili-subtitle-fetch 仓的 MEMORY.md）。
 * 返回 { state: 'ok'|'none'|'login-required', text, lan }。
 */
export async function fetchSubtitle(bvid, { cookieHeader = '', json = defaultJson } = {}) {
  const view = await json(API + '/x/web-interface/view?bvid=' + encodeURIComponent(bvid), cookieHeader);
  const cid = view.data && view.data.cid;
  if (!cid) return { state: 'none', text: '', lan: '' };
  const player = await json(
    API + '/x/player/wbi/v2?' + signWbi({ bvid, cid }, await mixinKey(cookieHeader, json)),
    cookieHeader
  );
  const subtitle = (player.data && player.data.subtitle) || {};
  const picked = pickSubtitle(subtitle.subtitles);
  if (!picked) return { state: cookieHeader ? 'none' : 'login-required', text: '', lan: '' };
  const url = picked.subtitle_url.startsWith('//') ? 'https:' + picked.subtitle_url : picked.subtitle_url;
  const payload = await json(url, cookieHeader);
  // 字幕 JSON 走的是同一个包装：code/data 也可能直接是裸 {body:[...]}。
  const text = parseSubtitleJson(payload.data && payload.data.body ? payload.data : payload);
  return { state: text ? 'ok' : 'none', text, lan: String(picked.lan || '') };
}

/** 一条视频属于哪个 UP 主：作者卡片上只有作者名和 BV 号时，靠它现场换 mid。 */
export async function fetchVideoOwner(bvid, { cookieHeader = '', json = defaultJson } = {}) {
  const view = await json(API + '/x/web-interface/view?bvid=' + encodeURIComponent(bvid), cookieHeader);
  const owner = (view.data && view.data.owner) || {};
  if (!owner.mid) return null;
  return { mid: String(owner.mid), name: String(owner.name || '') };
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
