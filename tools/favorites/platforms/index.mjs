// 平台注册表：加一个平台 = 加一个描述 + 在这里登记。
import { xhs } from './xhs.mjs';
import { douyin } from './douyin.mjs';
import { bilibili } from './bilibili.mjs';

export const PLATFORMS = { xiaohongshu: xhs, douyin, bilibili };
export const PLATFORM_ALIASES = {
  xhs: 'xiaohongshu', xiaohongshu: 'xiaohongshu', 小红书: 'xiaohongshu',
  douyin: 'douyin', dy: 'douyin', 抖音: 'douyin',
  bilibili: 'bilibili', b站: 'bilibili', 哔哩哔哩: 'bilibili', bl: 'bilibili'
};

export function resolvePlatform(name) {
  const key = PLATFORM_ALIASES[String(name || '').toLowerCase()] || PLATFORM_ALIASES[name];
  return key ? PLATFORMS[key] : null;
}
