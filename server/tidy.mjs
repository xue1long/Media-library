// 正文整理：把口播转录交给默认 LLM 提供商，去噪音、补结构、压长度。
// key 只在服务端（provider 从 meta 表读），浏览器只拿到整理后的文本。
// 纯函数（切块 / 提示词 / provider 选择）单独导出，便于 node 直接测试。

/** 整理规则写死在这里：改规则只改这一段。 */
export const TIDY_SYSTEM_PROMPT = [
  '你在整理素材库里的口播转录稿。',
  '规则：',
  '1. 去掉口播噪音：寒暄、求关注、重复、跑题段落。',
  '2. 只保留原文出现过的信息，不编造、不补充背景知识。',
  '3. 输出 Markdown：用 ## 分节标题 + 要点列表；只有一个话题时可只用一个标题。',
  '4. 保留数字、链接、时间戳、人名、工具名和结论性判断。',
  '5. 压到原文长度的 40% 以内。',
  '只输出整理后的正文，不要解释你的处理过程。'
].join('\n');

export const CHUNK_LIMIT = 12000;
export const MAX_CHUNKS = 4;

/**
 * 技能是追加、不是替换：基础规则在前且不可被覆盖（冲突时以基础规则为准）。
 * 技能为空 = 与没有技能系统时完全一样。
 */
export function systemPromptFor(skill) {
  const rules = String((skill && skill.rules) || '').trim();
  if (!rules) return TIDY_SYSTEM_PROMPT;
  return TIDY_SYSTEM_PROMPT + '\n\n本次额外要求（与上面的规则同时遵守；与上面冲突时以上面的规则为准）：\n' + rules;
}

/** 选提供商：优先默认，其次第一个能用的（有 base_url 和 model）。 */
export function pickProvider(providers) {
  const list = (Array.isArray(providers) ? providers : []).filter(function (p) {
    return p && String(p.base_url || '').trim() && String(p.model || '').trim();
  });
  return list.find(function (p) { return p.is_default; }) || list[0] || null;
}

/**
 * 按段落切块：每块不超过 limit 字，最多 maxChunks 块。
 * 单段超长时硬切；超出 maxChunks 的部分丢弃并标 truncated。
 */
export function splitBody(text, opts) {
  const limit = (opts && opts.limit) || CHUNK_LIMIT;
  const maxChunks = (opts && opts.maxChunks) || MAX_CHUNKS;
  const body = String(text || '').replace(/\r\n/g, '\n').trim();
  if (!body) return { chunks: [], truncated: false };

  const units = [];
  body.split(/\n{2,}/).forEach(function (para) {
    const p = para.trim();
    if (!p) return;
    if (p.length <= limit) { units.push(p); return; }
    for (let i = 0; i < p.length; i += limit) units.push(p.slice(i, i + limit));
  });

  const chunks = [];
  let cur = '';
  let cut = false;
  for (let i = 0; i < units.length; i++) {
    const u = units[i];
    if (cur && cur.length + 2 + u.length > limit) {
      chunks.push(cur);
      cur = '';
      // 装满了就停：剩下的段落（含当前这段）放弃，标记截断。
      if (chunks.length >= maxChunks) { cut = true; break; }
    }
    cur = cur ? cur + '\n\n' + u : u;
  }
  if (!cut && cur && chunks.length < maxChunks) chunks.push(cur);
  return { chunks: chunks, truncated: cut };
}

/** 每块的提示：多块时告诉模型这是第几块，避免它替别块做总结。system 为空用基础规则。 */
export function buildMessages(chunk, index, total, system) {
  const head = total > 1
    ? '这是原文的第 ' + (index + 1) + '/' + total + ' 部分，只整理这一部分。\n\n'
    : '';
  return [
    { role: 'system', content: system || TIDY_SYSTEM_PROMPT },
    { role: 'user', content: head + String(chunk || '') }
  ];
}

/** 按提供商协议发一次对话请求，返回纯文本。 */
export async function callChat(provider, messages, opts) {
  const timeoutMs = (opts && opts.timeoutMs) || 120000;
  // max_tokens 是「思考 + 正文」的总额度。会思考的模型（如 deepseek-v4.1-flash）在小额度下
  // 会把额度全烧在 reasoning 上，正文返回空串或半句话，症状是「整理失败：模型没有返回内容」。
  const maxTokens = (opts && opts.maxTokens) || 16000;
  const root = String(provider.base_url || '').replace(/\/$/, '');
  const chatPath = String(provider.chat_path || '').trim();
  const key = String(provider.api_key || '');
  const model = String(provider.model || '').trim();
  // 有些网关（如 OpenCode Go）要求带会话头，缺了会直接 400 MissingSessionID。
  const headers = {
    'Content-Type': 'application/json',
    'User-Agent': 'atlas-library/1.0',
    'x-opencode-session': 'atlas-' + (globalThis.crypto?.randomUUID ? globalThis.crypto.randomUUID() : Date.now())
  };

  let url;
  let payload;
  if (provider.api === 'anthropic-messages') {
    const system = messages.filter(function (m) { return m.role === 'system'; }).map(function (m) { return m.content; }).join('\n\n');
    url = root + (chatPath || '/v1/messages');
    payload = {
      model: model || 'default',
      max_tokens: maxTokens,
      system: system,
      messages: messages.filter(function (m) { return m.role !== 'system'; })
    };
    headers['anthropic-version'] = '2023-06-01';
    if (key) headers['x-api-key'] = key;
  } else {
    url = root + (chatPath || '/chat/completions');
    payload = { model: model || 'default', messages: messages, temperature: 0, max_tokens: maxTokens };
    if (key) headers.Authorization = 'Bearer ' + key;
  }

  const res = await fetch(url, {
    method: 'POST',
    headers: headers,
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(timeoutMs)
  });
  if (!res.ok) {
    const detail = (await res.text().catch(function () { return ''; })).slice(0, 300);
    throw new Error('HTTP ' + res.status + (detail ? '：' + detail : ''));
  }
  const data = await res.json().catch(function () { return {}; });
  const choice = (data.choices && data.choices[0]) || {};
  const text = provider.api === 'anthropic-messages'
    ? ((data.content && data.content[0] && data.content[0].text) || '')
    : ((choice.message || {}).content || '');
  const out = String(text).trim();
  if (!out) throw new Error('模型没有返回内容');
  // 截断的正文比报错更坏：半句话存进 bodyClean，看不出来是断的。宁可让用户重试。
  const finish = provider.api === 'anthropic-messages' ? data.stop_reason : choice.finish_reason;
  if (finish === 'length' || finish === 'max_tokens') throw new Error('模型输出被长度上限截断，请重试');
  return out;
}

/** 整理一段正文：切块 → 逐块调用 → 按顺序拼接。opts.system 可带技能追加后的系统提示词。 */
export async function tidyBody(text, provider, opts) {
  const parts = splitBody(text, opts);
  if (!parts.chunks.length) throw new Error('正文是空的');
  const system = (opts && opts.system) || TIDY_SYSTEM_PROMPT;
  const out = [];
  for (let i = 0; i < parts.chunks.length; i++) {
    out.push(await callChat(provider, buildMessages(parts.chunks[i], i, parts.chunks.length, system), opts));
  }
  let bodyClean = out.join('\n\n');
  if (parts.truncated) {
    bodyClean += '\n\n> 原文过长，只整理了前 ' + parts.chunks.length + ' 段（每段约 ' + CHUNK_LIMIT + ' 字）。';
  }
  return { bodyClean: bodyClean, chunks: parts.chunks.length, truncated: parts.truncated };
}
