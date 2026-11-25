/* ── 分类标签的共用件：受控词表校验 + 防御性解析 ────────────────────────────
   资料库（ADR-0047 / ADR-0048）与研究样本库（ADR-0049）共用同一套校验与解析，
   不各写一份 —— 词表外值的丢弃、空值的保留、warning 的措辞都只有一处定义。
   判定依据不同（资料库看图、研究样本库看提示词），但「模型给的值怎么收敛」是同一件事。 */

/** 主体 slug 的别名表：slug 本身、中文 label、label 按「/」拆开的每一段。 */
export function subjectAliasMap(vocab) {
  const map = new Map();
  const list = vocab && Array.isArray(vocab.subjects) ? vocab.subjects : [];
  for (const s of list) {
    map.set(String(s.value).toLowerCase(), s.value);
    if (!s.label) continue;
    map.set(s.label.toLowerCase(), s.value);
    for (const part of s.label.split('/')) {
      const t = part.trim().toLowerCase();
      if (t) map.set(t, s.value);
    }
  }
  return map;
}

/** 模型/人给的任意写法 → 词表内的 slug；词表外返回空串（调用方负责记 warning）。 */
export function subjectSlug(raw, vocab) {
  const key = String(raw ?? '').trim().toLowerCase();
  if (!key) return '';
  return subjectAliasMap(vocab).get(key) || '';
}

export function normalizeStyles(v) {
  const raw = Array.isArray(v) ? v : (v === undefined || v === null ? [] : [v]);
  return [...new Set(raw.map((x) => String(x).trim()).filter(Boolean))];
}

export function normalizeSubjects(v, vocab) {
  const raw = Array.isArray(v) ? v : (v === undefined || v === null ? [] : [v]);
  const out = [];
  for (const x of raw) {
    const slug = subjectSlug(x, vocab);
    if (slug && !out.includes(slug)) out.push(slug);
  }
  return out;
}

/** 画面题材：受控档 —— 与 subjects 同待遇，词表外的值直接丢（不静默改写成近义词）。
 *  词表为空表示「这一轮要自由给词」（研究样本库定题材词表的那一轮），此时不丢。 */
export function normalizeTopics(v, vocab) {
  const raw = Array.isArray(v) ? v : (v === undefined || v === null ? [] : [v]);
  const allowed = new Set(((vocab && vocab.topics) || []).map((t) => String(t).trim()));
  const out = [];
  for (const x of raw) {
    const t = String(x).trim();
    if (!t) continue;
    if (allowed.size && !allowed.has(t)) continue;
    if (!out.includes(t)) out.push(t);
  }
  return out;
}

/** 容错 JSON 提取（抄 tools/decompose-explore.ts:242-252）：去围栏、抠大括号；解析不出来返回 null。 */
export function extractJson(raw) {
  let text = String(raw ?? '').trim();
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/m.exec(text);
  if (fenced) text = fenced[1].trim();
  if (!text.startsWith('{')) {
    const start = text.indexOf('{');
    const end = text.lastIndexOf('}');
    if (start >= 0 && end > start) text = text.slice(start, end + 1);
  }
  try { return JSON.parse(text); } catch { return null; }
}

export function oneLine(text) {
  return String(text ?? '').replace(/\s*\r?\n\s*/g, ' ').trim();
}

/** 模型给的值可能是字符串也可能是数组；字符串按中英文逗号/顿号拆（不按空格拆 —— 英文风格词里有空格）。 */
export function tagValues(v) {
  const raw = Array.isArray(v) ? v : [v];
  const out = [];
  for (const item of raw) {
    if (item === undefined || item === null) continue;
    for (const part of String(item).split(/[,，、;；]/)) {
      const t = part.trim();
      if (t) out.push(t);
    }
  }
  return out;
}

/**
 * 把模型的输出收敛成 { styles, subjects, topics, warnings }。
 * 规则：**判不出就留空**（空数组是合法答案）；词表外的值直接丢并记 warning；
 * 解析不出 JSON 时三个标签都空 —— 绝不因为模型不听话就打断流程。
 */
export function parseTags(rawText, vocab) {
  const warnings = [];
  const obj = extractJson(rawText);
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
    return { styles: [], subjects: [], topics: [], warnings: ['模型输出不是合法 JSON，三个标签留空'] };
  }
  const styles = [];
  const subjects = [];
  const topics = [];
  const styleAllowed = new Set(((vocab && vocab.styles) || []).map((s) => String(s).trim()));
  for (const v of tagValues(obj.style ?? obj.styles)) {
    if (styleAllowed.size && !styleAllowed.has(v)) { warnings.push(`风格值不在词表内，已丢弃：${v}`); continue; }
    if (!styles.includes(v)) styles.push(v);
  }
  for (const v of tagValues(obj.subject ?? obj.subjects)) {
    const slug = subjectSlug(v, vocab);
    if (!slug) { warnings.push(`主体值不在词表内，已丢弃：${v}`); continue; }
    if (!subjects.includes(slug)) subjects.push(slug);
  }
  const topicAllowed = new Set(((vocab && vocab.topics) || []).map((t) => String(t).trim()));
  for (const v of tagValues(obj.topics ?? obj.topic)) {
    if (topicAllowed.size && !topicAllowed.has(v)) { warnings.push(`题材值不在词表内，已丢弃：${v}`); continue; }
    if (!topics.includes(v)) topics.push(v);
  }
  if (!styles.length && !subjects.length && !topics.length && !warnings.length) {
    warnings.push('模型没有给出画面风格、主体与题材标签');
  }
  return { styles, subjects, topics, warnings };
}
