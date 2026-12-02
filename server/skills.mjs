// 技能：正文整理的**附加**规则。一个 .md 一个技能，front matter 写 name / description。
// 技能是可选增强，所以坏文件返回 error 而不是抛错——不像 pools.mjs 那样拦启动。
// 每次请求现读磁盘：改完 markdown 立刻生效，没有缓存要失效。
import fs from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';

const FRONT_MATTER = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/;

/** 技能的两类消费者：正文整理只认 tidy，提示词拆解只认 decompose。 */
export const SKILL_KINDS = ['tidy', 'decompose'];

/** 解析一个技能文件。id 由文件名决定（去掉 .md），允许中文与空格。 */
export function parseSkill(text, id) {
  const src = String(text || '').replace(/^\uFEFF/, '');
  const m = FRONT_MATTER.exec(src);
  if (!m) return { error: '开头缺少 front matter（--- 块）' };
  let meta;
  try {
    meta = YAML.parse(m[1]) || {};
  } catch (err) {
    return { error: 'front matter 解析失败：' + err.message };
  }
  const name = String(meta.name || '').trim();
  if (!name) return { error: 'front matter 缺少 name' };
  // 未知 kind 不静默当成 tidy：那会让拆解技能被悄悄喂进整理链路，症状是「绑了但输出不对」。
  const kind = String(meta.kind || 'tidy').trim();
  if (!SKILL_KINDS.includes(kind)) {
    return { error: 'kind 只能是 ' + SKILL_KINDS.join(' / ') + '，收到「' + kind + '」' };
  }
  const rules = src.slice(m[0].length).trim();
  if (!rules) return { error: '没有规则正文' };
  return {
    skill: { id: String(id), name, kind, description: String(meta.description || '').trim(), rules }
  };
}

/** 扫目录：忽略点开头与非 .md；坏文件进 errors，不影响其余技能。目录不存在 = 没有技能。 */
export function listSkills(dir) {
  const skills = [];
  const errors = [];
  let names;
  try {
    names = fs.readdirSync(dir);
  } catch (err) {
    if (err && err.code === 'ENOENT') return { skills, errors };
    throw err;
  }
  names.sort().forEach((file) => {
    if (file.startsWith('.') || !/\.md$/i.test(file)) return;
    const id = file.slice(0, -3);
    let text;
    try {
      text = fs.readFileSync(path.join(dir, file), 'utf8');
    } catch (err) {
      errors.push({ file, error: String((err && err.message) || err) });
      return;
    }
    const out = parseSkill(text, id);
    if (out.error) errors.push({ file, error: out.error });
    else skills.push(out.skill);
  });
  return { skills, errors };
}

/** 按 id 找技能；找不到（含空 id）返回 null，调用方回退。传 kind 时只认该类的技能。 */
export function findSkill(dir, id, kind) {
  const want = String(id || '').trim();
  if (!want) return null;
  const hit = listSkills(dir).skills.find((s) => s.id === want) || null;
  if (hit && kind && hit.kind !== kind) return null;
  return hit;
}
