// Netscape cookies.txt 的读写。多个平台共用同一个文件格式，域过滤按平台传进来。
import fs from 'node:fs';

export function isDomain(domain, suffix) {
  const host = String(domain || '').replace(/^\./, '');
  return host === suffix || host.endsWith('.' + suffix);
}

/** cookies.txt → Cookie 请求头，只取指定域的。 */
export function loadCookieHeader(file, domainSuffix = 'xiaohongshu.com') {
  if (!file || !fs.existsSync(file)) return '';
  const jar = [];
  for (let line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    line = line.trim();
    if (!line) continue;
    if (line.startsWith('#HttpOnly_')) line = line.slice('#HttpOnly_'.length);
    else if (line.startsWith('#')) continue;
    const parts = line.split('\t');
    if (parts.length < 7) continue;
    if (!isDomain(parts[0], domainSuffix)) continue;
    jar.push(parts[5] + '=' + parts.slice(6).join('\t'));
  }
  return jar.join('; ');
}

/** 这个 jar 里有没有这个域下名为 name 且非空的 cookie（用来判「登录态还在不在」）。 */
export function hasCookie(file, name, domainSuffix) {
  if (!file || !fs.existsSync(file)) return false;
  for (let line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    line = line.trim();
    if (!line) continue;
    if (line.startsWith('#HttpOnly_')) line = line.slice('#HttpOnly_'.length);
    else if (line.startsWith('#')) continue;
    const parts = line.split('\t');
    if (parts.length < 7) continue;
    if (!isDomain(parts[0], domainSuffix)) continue;
    if (parts[5] === name && parts.slice(6).join('\t')) return true;
  }
  return false;
}
