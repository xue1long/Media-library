#!/usr/bin/env node
/**
 * 研究样本库的三轴打标（ADR-0049）。
 *
 * 只按**原始提示词**判定，不看图、不喂七段拆解、不喂 Midlibrary 原标签 ——
 * 后两者分别是规则产物与平台产物，喂进去模型会继承其偏见，
 * 「模型 vs 规则」那道对照就失效了（ADR-0049 §1）。
 *
 * 判不出的那一轴就留空：模型可以给空数组，提示词过短（<30 字）直接跳过调用。
 * 留空的条目照样写进结果文件 —— 缺行等于分母是假的（ADR-0049 §8）。
 *
 * 用法：
 *   node scripts/tag-explore.mjs                    # 全量（跳过已打标的，可续跑）
 *   node scripts/tag-explore.mjs --sample 60        # 分层抽样 60 条（校准用）
 *   node scripts/tag-explore.mjs --limit 5          # 前 5 条（冒烟）
 *   node scripts/tag-explore.mjs --only <jobId>     # 单条
 *   node scripts/tag-explore.mjs --force            # 连已有标签的也重打
 */
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import yaml from 'js-yaml';
import { fileURLToPath } from 'node:url';
import { parseTags } from './tag-contract.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '..', '..');
// --root：快照与结果写到工作区（采集器的产物目录）；词表与 .env 跟着本仓库走。
const argRoot = (() => {
  const i = process.argv.indexOf('--root');
  return i >= 0 ? process.argv[i + 1] : null;
})();
const ROOT = argRoot ? path.resolve(argRoot) : path.resolve(HERE, '..');
const EXPLORE_YAML = path.join(ROOT, 'config', 'explore.yaml');
// 词表的唯一真源是 pools/mj.json（轴 S 风格 / B 主体 / T 题材），
// 与 assets.tags 的打标池是同一份文件 —— 不再维护第二份 yaml。
const VOCAB_POOL = path.join(REPO_ROOT, 'pools', 'mj.json');
const OUT_JSON = path.join(ROOT, 'config', 'explore-tags.json');
const TAXONOMY_JS = path.join(HERE, 'sample-taxonomy.js');

/** 提示词短于这个字数就不值得调模型（实测 <30 字 28 条；这类风格与题材无从判断）。 */
const MIN_PROMPT_CHARS = 30;
const MAX_ATTEMPTS = 3;

/* ── 参数 ──────────────────────────────────────────────────────────── */
const argv = process.argv.slice(2);
const flag = (name) => argv.includes(`--${name}`);
const opt = (name, dflt) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : dflt;
};

/* ── 词表 / 数据 ──────────────────────────────────────────────────── */
function readYaml(file) {
  return yaml.load(fs.readFileSync(file, 'utf8')) || {};
}

function readVocab() {
  const pool = JSON.parse(fs.readFileSync(VOCAB_POOL, 'utf8'));
  const byAxis = (axis) => (Array.isArray(pool.tags) ? pool.tags : [])
    .filter((t) => t && t.axis === axis)
    .map((t) => String(t.name).trim())
    .filter(Boolean);
  return {
    subjects: (Array.isArray(pool.tags) ? pool.tags : [])
      .filter((t) => t && t.axis === 'B')
      .map((t) => ({ value: String(t.name).trim(), label: String(t.label || t.name) })),
    styles: byAxis('S'),
    topics: byAxis('T'),
  };
}

/** 规则推算的分类（ADR-0028）—— 只用来做**分层抽样**（现成的语料成分代理），
 *  不参与判定，也不进结果。模块是浏览器 IIFE，用一个 window 沙箱加载。 */
function loadRuleTaxonomy() {
  try {
    const sandbox = { window: {} };
    vm.createContext(sandbox);
    vm.runInContext(fs.readFileSync(TAXONOMY_JS, 'utf8'), sandbox);
    return sandbox.window.SAMPLE_TAXONOMY || null;
  } catch {
    return null;
  }
}

/* ── LLM（与 materials-api.mjs 的 callLlm 同形，但 temperature 与超时口径不同，不共用） ── */
function readEnvValue(name) {
  const fromProcess = process.env[name];
  if (fromProcess) return fromProcess;
  try {
    const text = fs.readFileSync(path.join(REPO_ROOT, '.env'), 'utf8');
    const m = new RegExp(`^${name}\\s*=\\s*(.*)$`, 'm').exec(text);
    return m ? m[1].trim().replace(/^["']|["']$/g, '') : '';
  } catch {
    return '';
  }
}

async function callChat(messages, { baseUrl, apiKey, model, timeoutMs }) {
  const url = `${baseUrl.replace(/\/+$/, '')}/chat/completions`;
  const body = { model, messages, temperature: 0, response_format: { type: 'json_object' } };
  const post = (b) => fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
    body: JSON.stringify(b),
    signal: AbortSignal.timeout(timeoutMs),
  });
  let res = await post(body);
  if (res.status === 400) {
    const detail = await res.text().catch(() => '');
    // 有些兼容代理不认 response_format：去掉再试一次。
    if (/response_format|json_object/i.test(detail)) {
      const fallback = { ...body };
      delete fallback.response_format;
      res = await post(fallback);
    } else {
      throw new Error(`代理返回 400：${detail.slice(0, 300)}`);
    }
  }
  if (!res.ok) {
    const detail = await res.text().catch(() => '');
    throw new Error(`代理返回 ${res.status}：${detail.slice(0, 300)}`);
  }
  const data = await res.json();
  const content = data?.choices?.[0]?.message?.content;
  if (typeof content !== 'string' || !content.trim()) throw new Error('代理返回内容为空');
  return content;
}

/* ── 判定契约 ──────────────────────────────────────────────────────── */
function contractText(vocab) {
  const topicRule = vocab.topics.length
    ? `画面题材（topics）从下列词表里挑，给一个数组，给不了就空数组：${vocab.topics.join('、')}`
    : '画面题材（topics）：自由给 1–2 个中文词（这是哪套世界：时代与文化、神话体系、未来设定）；给不了就空数组';
  return [
    '【分类标签（ADR-0049）】',
    '只输出一个 JSON 对象，不要 Markdown、不要解释、不要代码块围栏：',
    '{"styles":["<画面风格>"],"subjects":["<画面主体>"],"topics":["<画面题材>"]}',
    vocab.styles.length
      ? `画面风格（styles）必须从下列词表里原样挑一个：${vocab.styles.join('、')}`
      : '画面风格（styles）自由给一个中文词（怎么成像：构图与打光、笔触、材质、成像类型），不要给英文',
    '画面主体（subjects）必须从下面这组值里原样挑一个（slug，不要写中文）：',
    ...vocab.subjects.map((s) => `- ${s.value}（${s.label}）`),
    topicRule,
    '判定判据：画面风格 = 怎么成像；画面主体 = 画面正中的那个东西是什么；画面题材 = 这是哪套世界。',
    '判不出的那一轴就留空数组，不要猜。',
    '只根据给你的这条提示词判断，不要去猜图片长什么样。',
  ].join('\n');
}

/* ── 分层抽样：覆盖长尾档，而不是随机的 60 条 ─────────────────────── */
function stratifiedSample(jobs, n, tax) {
  if (!tax) return jobs.slice(0, n);
  const groups = new Map();
  for (const job of jobs) {
    const key = `${tax.mediumOf(job)}/${tax.subjectOf(job)}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(job);
  }
  const sorted = [...groups.values()].sort((a, b) => b.length - a.length || 0);
  const picked = [];
  for (const g of sorted) { if (picked.length >= n) break; picked.push(g[0]); }
  let round = 1;
  while (picked.length < n) {
    let added = false;
    for (const g of sorted) {
      if (picked.length >= n) break;
      if (g[round]) { picked.push(g[round]); added = true; }
    }
    if (!added) break;
    round += 1;
  }
  return picked;
}

/* ── 主流程 ────────────────────────────────────────────────────────── */
async function main() {
  const vocab = readVocab();
  const explore = readYaml(EXPLORE_YAML);
  const jobs = Array.isArray(explore.jobs) ? explore.jobs : [];
  const cfg = {
    baseUrl: readEnvValue('MJ_DECOMPOSE_BASE_URL'),
    apiKey: readEnvValue('MJ_DECOMPOSE_API_KEY'),
    model: readEnvValue('MJ_DECOMPOSE_MODEL'),
    timeoutMs: Number(readEnvValue('MJ_DECOMPOSE_TIMEOUT_MS')) || 90000,
    concurrency: Number(readEnvValue('MJ_DECOMPOSE_CONCURRENCY')) || 3,
  };
  if (!cfg.baseUrl || !cfg.apiKey || !cfg.model) {
    console.error('LLM 未配置：请在项目根 .env 里填 MJ_DECOMPOSE_BASE_URL / MJ_DECOMPOSE_API_KEY / MJ_DECOMPOSE_MODEL');
    process.exit(1);
  }

  const results = fs.existsSync(OUT_JSON) ? JSON.parse(fs.readFileSync(OUT_JSON, 'utf8')) : {};
  const tax = loadRuleTaxonomy();

  let targets = jobs;
  const sampleN = Number(opt('sample', 0));
  if (sampleN > 0) targets = stratifiedSample(jobs, sampleN, tax);
  const limit = Number(opt('limit', 0));
  if (limit > 0) targets = targets.slice(0, limit);
  const only = opt('only', '');
  if (only) targets = jobs.filter((j) => j.id === only);
  if (!flag('force')) targets = targets.filter((j) => !results[j.id]);

  console.log(`[tag-explore] 词表：styles ${vocab.styles.length} · subjects ${vocab.subjects.length} · topics ${vocab.topics.length || '（自由给词）'}`);
  console.log(`[tag-explore] 待处理 ${targets.length} 条 / 全库 ${jobs.length} 条 · 并发 ${cfg.concurrency} · temperature 0`);

  const writeOut = () => {
    const tmp = `${OUT_JSON}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(results, null, 1));
    fs.renameSync(tmp, OUT_JSON);
  };

  const stats = { ok: 0, short: 0, failed: 0, skipped: 0 };
  let done = 0;

  async function tagOne(job) {
    const prompt = String(job.prompt || '').trim();
    if (prompt.length < MIN_PROMPT_CHARS) {
      results[job.id] = { styles: [], subjects: [], topics: [], manual: [], note: `提示词过短（${prompt.length} 字），跳过判定` };
      stats.short += 1;
      return;
    }
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
      try {
        const raw = await callChat([
          { role: 'system', content: contractText(vocab) },
          { role: 'user', content: `这条 Midjourney 提示词描述的画面：\n${prompt}\n\n按上面的 JSON 格式给出三个标签。` },
        ], cfg);
        const parsed = parseTags(raw, vocab);
        results[job.id] = { ...parsed, manual: [] };
        stats.ok += 1;
        if (parsed.warnings.length) console.log(`  [warn] ${job.id} ${parsed.warnings.join(' / ')}`);
        return;
      } catch (err) {
        if (attempt === MAX_ATTEMPTS) {
          results[job.id] = { styles: [], subjects: [], topics: [], manual: [], note: `判定失败：${(err && err.message) || err}` };
          stats.failed += 1;
          console.log(`  [fail] ${job.id} ${(err && err.message) || err}`);
          return;
        }
        // 429（Token Plan 速率限制）要等得比普通错误久得多，500ms·2ⁿ 对它没用。
        const msg = String((err && err.message) || err);
        const backoff = /429|rate_limit|速率限制/i.test(msg) ? 20000 * attempt : 500 * 2 ** (attempt - 1);
        await new Promise((r) => setTimeout(r, backoff));
      }
    }
  }

  const queue = [...targets];
  const workers = Array.from({ length: Math.min(cfg.concurrency, queue.length) }, async () => {
    while (queue.length) {
      const job = queue.shift();
      await tagOne(job);
      done += 1;
      if (done % 20 === 0) { writeOut(); console.log(`  … 已处理 ${done}/${targets.length}（成功 ${stats.ok} · 过短 ${stats.short} · 失败 ${stats.failed}）`); }
    }
  });
  await Promise.all(workers);
  writeOut();

  stats.skipped = jobs.length - Object.keys(results).length;
  console.log(`[tag-explore] 完成：成功 ${stats.ok} · 过短跳过 ${stats.short} · 失败 ${stats.failed} · 全库未打标 ${stats.skipped}`);
  console.log(`[tag-explore] 结果 → ${path.relative(ROOT, OUT_JSON)}`);
}

main().catch((err) => { console.error(err); process.exit(1); });
