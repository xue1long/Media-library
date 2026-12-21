#!/usr/bin/env node
// 视频转录打标：标题 + 摘要 → 池内标签（P 平台 / A 域 / A2 子主题 / D 形态 / F 形式留空）。
// 规则版可离线全量跑；LLM 版（--source llm）等 TAG_LLM_* 配好后实现，接口已留。
//
// 用法：
//   node tools/tag-bili.mjs --source llm --only-missing D --free --dry-run --dump .tmp/form-free.jsonl   # 池外自由命名，只落 dump
//   node tools/tag-bili.mjs --apply-dump .tmp/form-apply.jsonl --write   # 按 dump 里的 form 只并 D 写库
//   node tools/tag-bili.mjs --source llm --topics --has 作品展示 --free --dry-run --dump .tmp/topic-free.jsonl   # 题材：池外命名
//   node tools/tag-bili.mjs --source llm --topics --has 作品展示 --write --dump .tmp/topic-snapshot.jsonl        # 题材：按池内题材重判并落库
//   node tools/tag-bili.mjs --source llm --topics --has "AI工具与编程,AI·提示词与工作流" --replace-topic "AI·提示词与工作流" --write   # 只重判某个题材槽位
//   node tools/tag-bili.mjs --source llm --topics --has AI工具与编程 --lacks-topic --write     # 只挑域内没有题材的素材
//   node tools/tag-bili.mjs --source llm --only-missing D --rejudge --has "AI工具与编程,资讯动态" --write   # 形态重判（覆盖已有）
//   node tools/tag-bili.mjs --dry-run                  # 全量只算不写，出报告
//   node tools/tag-bili.mjs --dry-run --limit 200      # 只算前 200 条
//   node tools/tag-bili.mjs --calib .tmp/bili-calib-labels.tsv   # 与人工定标对比
//   node tools/tag-bili.mjs --write                    # 实写（PATCH，需服务在跑）
//   node tools/tag-bili.mjs --source llm --write        # 后期：需 TAG_LLM_BASE_URL/API_KEY/MODEL
//   node tools/tag-bili.mjs --source llm --only-missing D --dry-run --limit 100   # 只补形态，先看样本
//   node tools/tag-bili.mjs --source llm --only-missing D --write --resume .tmp/form-progress.jsonl --dump .tmp/form-dump.jsonl
//
// `--only-missing D`：只挑没有该轴标签的素材，且**只并入该轴**（旧 P/A/A2/池外标签原样保留），
// 供「已有域、缺形态」的补标使用；`无关内容` 按定义无形态，不参与，单独计数。
//
// `--merge`：只替换/补上 A/A2/D 三个内容轴，平台标签与导入标签原样保留；判不出域时整条不动。
// 巡检里的「入库即打标」用它——那条路不允许冲掉别人的标签。
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { createPools, mergeAxisTag } from '../server/pools.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const LIB = process.env.LIB_DIR || path.join(ROOT, 'library');
const POOLS = process.env.POOLS_DIR || path.join(ROOT, 'pools');
const BASE = process.env.ATLAS_API || 'http://127.0.0.1:7788';

const argv = process.argv.slice(2);
const flag = (n) => argv.includes('--' + n);
const opt = (n, d) => {
  const i = argv.indexOf('--' + n);
  return i >= 0 ? argv[i + 1] : d;
};

const cfg = {
  dryRun: !flag('write'),
  limit: Number(opt('limit', '0')) || 0,
  offset: Number(opt('offset', '0')) || 0,
  concurrency: Number(opt('concurrency', '4')) || 4,
  minInterval: Number(opt('min-interval', '400')) || 0,
  source: opt('source', 'rule'),
  onlyMissing: opt('only-missing', '').toUpperCase(),
  free: flag('free'),
  topics: flag('topics'),
  noVision: flag('no-vision'),
  merge: flag('merge'),
  rejudge: flag('rejudge'),
  replaceTopic: opt('replace-topic', ''),
  lacksTopic: flag('lacks-topic'),
  hasTag: opt('has', ''),
  applyDump: opt('apply-dump', ''),
  maxTags: Number(opt('max-tags', '5')) || 5,
  calib: opt('calib', ''),
  dump: opt('dump', ''),
  out: opt('out', path.join(ROOT, 'reports', 'bili-retag-' + new Date().toISOString().slice(0, 10) + '.json')),
};

const pools = createPools({ dir: POOLS });
const pool = pools.poolFor('视频转录');
if (!pool) {
  console.error('找不到视频转录的池：' + path.join(POOLS, 'bili.json'));
  process.exit(1);
}
const byName = pool.byName;
const T = (name) => {
  const e = byName.get(name);
  if (!e) {
    console.error('池里没有标签「' + name + '」，先补 pools/bili.json');
    process.exit(1);
  }
  return name;
};

const clean = (s) => String(s || '')
  .split('抓取状态')[0].split('知识库')[0].replace(/[\s·]+$/, '')
  .replace(/\s+/g, ' ').trim();

/* ── 规则表：加权打分，分高者胜；同分按 DOMAIN_ORDER ─────────────── */
const DOMAIN_ORDER = ['网文写作', '内容创作与设计', '视频与多媒体', '图像生成', '视频生成', 'AI工具与编程', '知识管理与学习', '生活与娱乐'];
const DOMAIN_RULES = {
  '网文写作': [[/网文|写小说|小说作者|网文作者|写手|开篇|黄金三章|爽点|伏笔|人设|拆书|细纲|大纲|同人文|追读|完读率|存稿|文学技法/, 3], [/签约|稿费|读者|题材|仙侠|玄幻|言情|作者|视角|小说|剧情|写法|故事|叙事|章节|钩子|版权|收益|分成|维权|盗版|结算|平台运营/, 1]],
  '图像生成': [[/生图|图像生成|出图|图生图|换图|参考图|分镜图|角色设定|ComfyUI|Midjourney|Nano Banana|即梦|seedream/, 3], [/图片|插画/, 1]],
  '视频生成': [[/视频生成|生视频|图生视频|文生视频|数字人|漫剧|首尾帧|可灵|seedance|krea|Remotion|HyperFrames/, 3], [/视频/, 1]],
  'AI工具与编程': [[/AI|人工智能|Claude|Codex|Agent|Skill|MCP|OpenClaw|GPT|Gemini|DeepSeek|harness|vibe coding|大模型|编程|代码|开源|GitHub/, 3], [/提示词|prompt|工作流|自动化|workflow/, 2]],
  '内容创作与设计': [[/PPT|幻灯片|海报|排版|SVG|Figma|网页设计|视觉设计|封面图|贴图/, 3], [/网页|动效|设计/, 1]],
  '视频与多媒体': [[/剪辑|调色|运镜|拍摄|镜头|灯光|口播|拉片|转场|混剪/, 3], [/视频|后期/, 1]],
  '知识管理与学习': [[/知识库|Obsidian|笔记|学习方法|认知|读书|Karpathy|RAG|信息源|复利|记忆法|软件|工具|安装|配置|建模|Office|Excel|Word|SolidWorks|Blender|CAD/, 3], [/知识|学习/, 1]],
  '生活与娱乐': [[/穿搭|汉服|美食|做饭|鸡腿|旅行|心理|成长|情绪|电影|游戏|原神|舞蹈|音乐|发型|情感|运气|治愈|健康|健身|减肥|家电|维修|清洗|理发|天气|心情|萌|动漫|解说|日常|vlog/, 3], [/生活|情感/, 1]],
};

const JUNK_RE = /已失效视频|^[\d\s#]+$/;

const SUB_RULES = {
  '网文写作': [
    ['网文·情节结构', /情节|剧情|结构|冲突|高潮|铺垫|伏笔|完读率|节奏|主线/],
    ['网文·人物塑造', /人物|人设|角色|反派|主角|配角|塑造/],
    ['网文·文笔与描写', /文笔|描写|视角|叙述|写水|表达|对话|修辞/],
    ['网文·世界观设定', /世界观|设定|金手指|修炼|力量体系/],
    ['网文·爽点与节奏', /爽点|爽感|期待感|倒计时|节奏|燃点/],
    ['网文·题材与类型', /题材|类型|修仙|仙侠|玄幻|言情|同人|冷门|热门/],
    ['网文·拆书与案例', /拆书|拆解|案例|精读|分析/],
    ['网文·开篇与钩子', /开篇|开头|黄金三章|书名|简介|钩子/],
    ['网文·大纲与规划', /大纲|细纲|提纲|规划|存稿/],
    ['网文·签约与推荐', /签约|推荐|榜单|编辑|内投|上架/],
    ['网文·收益与版权', /收益|稿费|版权|分成|维权|盗版|结算/],
    ['网文·作者运营', /运营|变现|涨粉|流量|选题|自媒体|粉丝|账号|爆款|作者/],
  ],
  'AI工具与编程': [
    ['AI·编程与Agent', /编程|代码|Agent|Skill|MCP|Claude Code|Codex|OpenClaw|开源|GitHub|harness|前端|接口|CLI/],
    ['AI·提示词技巧', /提示词|prompt|咒语/],
    ['AI·Skill与工作流', /工作流|workflow|自动化|流程|模板|SOP/],
    ['AI·模型与产品', /模型|GPT|Gemini|DeepSeek|产品|评测|对比|实测|发布会|开源项目/],
    ['AI·角色与二次元', /二次元|角色|cos|动漫|人设图/],
    ['AI·人像与写真', /人像|写真|自拍|头像/],
    ['AI·风景与场景', /风景|场景|背景|空镜/],
    ['AI·产品与电商', /产品图|主图|电商|商品/],
  ],
  '图像生成': [
    ['图像生成·角色与二次元', /二次元|角色|cos|动漫|人设图/],
    ['图像生成·人像与写真', /人像|写真|自拍|头像/],
    ['图像生成·风景与场景', /风景|场景|背景|空镜/],
    ['图像生成·产品与电商', /产品图|主图|电商|商品/],
  ],
  '视频生成': [
    ['视频生成·角色与二次元', /二次元|角色|cos|动漫|人设/],
    ['视频生成·人像与写真', /人像|写真|数字人|口播人/],
    ['视频生成·风景与场景', /风景|场景|背景|空镜/],
    ['视频生成·产品与电商', /产品|电商|商品|广告片/],
  ],
  '内容创作与设计': [
    ['设计·PPT与演示', /PPT|幻灯片|演示|汇报|课件/],
    ['设计·网页与动效', /网页|前端|动效|SVG|Figma|HTML|原型/],
    ['设计·视觉与海报', /海报|视觉|排版|封面图|贴图|配色|字体/],
  ],
  '视频与多媒体': [
    ['视频·剪辑与后期', /剪辑|后期|成片|拉片|混剪|剪映|转场/],
    ['视频·拍摄与运镜', /拍摄|运镜|镜头|口播|机位|景别|表达/],
    ['视频·调色与灯光', /调色|灯光|打光|布光|色温/],
  ],
  '知识管理与学习': [
    ['知识·笔记与知识库', /知识库|Obsidian|笔记|RAG|信息源|第二大脑/],
    ['知识·学习方法与认知', /学习方法|认知|读书|复利|记忆|习惯|成长/],
    ['知识·软件与工具', /软件|工具|安装|配置|建模|Office|Excel|Word|SolidWorks|Blender|CAD|PS|PR|AE/],
  ],
  '生活与娱乐': [
    ['生活·心理与成长', /心理|成长|情绪|运气|自信|治愈/],
    ['生活·审美与穿搭', /穿搭|汉服|发型|审美|风格|衣服|妆/],
    ['娱乐·影视与游戏', /电影|影视|游戏|原神|解说|剧情|混剪|动漫/],
  ],
};

const FORM_RULES = [
  ['实操教程', /教程|入门|手把手|保姆级|教学|详解|从0到1|实操|步骤|指南|零基础/],
  ['案例拆解', /拆解|拆书|案例|复盘|精读|剖析|分析/],
  ['观点经验', /观点|心得|经验|避坑|吐槽|聊聊|谈谈|看法|反思|建议/],
  ['资讯动态', /发布|上线|开源|更新|热榜|资讯|官宣|内测|最新/],
  ['工具测评', /测评|实测|对比|横评|体验|亲测/],
];

// 文本统一小写，规则一律大小写无关（否则 AI/Claude/PPT/Codex 永远匹配不上）。
for (const k of Object.keys(DOMAIN_RULES)) {
  DOMAIN_RULES[k] = DOMAIN_RULES[k].map(([re, w]) => [new RegExp(re.source, 'i'), w]);
}
for (const k of Object.keys(SUB_RULES)) {
  SUB_RULES[k] = SUB_RULES[k].map(([name, re]) => [name, new RegExp(re.source, 'i')]);
}
for (let i = 0; i < FORM_RULES.length; i++) {
  FORM_RULES[i][1] = new RegExp(FORM_RULES[i][1].source, 'i');
}

function matchDomain(text) {
  if (JUNK_RE.test(text)) return '无关内容';
  let best = '';
  let bestScore = 0;
  for (const name of DOMAIN_ORDER) {
    let score = 0;
    for (const [re, w] of DOMAIN_RULES[name]) {
      const m = text.match(re);
      if (m) score += w;
    }
    if (score > bestScore) { best = name; bestScore = score; }
  }
  return best || '无关内容';
}

function matchSubs(text, domain, max = 2) {
  const rules = SUB_RULES[domain] || [];
  const hits = [];
  for (const [sub, re] of rules) {
    if (hits.length >= max) break;
    if (re.test(text)) hits.push(T(sub));
  }
  return hits;
}

function matchForm(text) {
  for (const [form, re] of FORM_RULES) if (re.test(text)) return form;
  return '';
}

/** 平台来自 origin（权威），不交给模型判断。 */
function platformTagOf(row) {
  try {
    const o = JSON.parse(row.origin || '{}');
    return { bilibili: 'B站', douyin: '抖音', xiaohongshu: '小红书' }[o.platform] || '';
  } catch {
    return '';
  }
}

/** 一条素材 → 标签数组。平台来自来源（权威），F 形式由视觉通道补，这里留空。 */
function classifyRow(row) {
  const platform = platformTagOf(row);
  const text = (row.title + ' ' + clean(row.desc)).toLowerCase();
  const domain = matchDomain(text);
  const tags = [];
  if (domain === '无关内容') {
    // 无关内容独占：不附平台，否则「无关内容」筛选会混进带平台的条目。
    return { tags: [T('无关内容')], domain, subs: [], form: '' };
  }
  if (platform) tags.push(T(platform));
  tags.push(T(domain));
  const subs = matchSubs(text, domain, 2);
  tags.push(...subs);
  const form = matchForm(text);
  if (form) tags.push(T(form));
  if (tags.length > cfg.maxTags) tags.length = cfg.maxTags;
  return { tags, domain, subs, form };
}

/* ── LLM 通道（后期实现）───────────────────────────────────────── */
/** 打标系统提示词：域优先级 + 子主题线索 + 形态定义；平台由系统注入，不让模型输出。 */
const SYSTEM_PROMPT = [
  '你是中文视频内容的分类器。只输出 JSON：{"tags":["..."]}，不要解释、不要代码块。',
  '从给定标签里选：内容域 1 个（必须），子主题 0-2 个（必须属于所选域），内容形态 0-1 个。不要输出平台标签（课程系统会按来源注入）。',
  '',
  '域判定优先级（按顺序，先命中者优先）：',
  '1) 讲写作方法、拆书、开篇、签约、稿费、作者收益、作者成长/自媒体运营 → 网文写作。',
  '2) 讲 AI 生成**画面**本身（文生图、出图、换图、参考图、分镜图、角色设定图）→ 图像生成。',
  '3) 讲 AI 生成**视频**本身（文生视频、图生视频、数字人、漫剧、首尾帧、动效成片）→ 视频生成。',
  '4) 主题是工具/模型/Agent/提示词/Skill 与工作流本身（评测、教程、流程搭建）→ AI工具与编程。',
  '5) 主题是“产出交付物”的方法（做 PPT、海报、网页、排版、剪辑成片）→ 内容创作与设计 或 视频与多媒体。',
  '   反过来，讲人工技法（拍摄运镜、手工剪辑、调色、排版设计思路）→ 视频与多媒体 或 内容创作与设计，即使提到 AI 也只是辅助。',
  '6) 软件安装、配置、建模、办公软件操作 → 知识管理与学习（子主题：软件与工具）。',
  '7) 影视/游戏/动漫作品解读 → 生活与娱乐（子主题：影视与游戏）；讲“把小说改编成短剧的写法” → 网文写作（题材与类型）。',
  '8) 日常生活、心理成长、穿搭、美食、旅行 → 生活与娱乐。',
  '9) 已失效、纯数字、无任何可读信息 → 只给 无关内容（独占，不要加任何别的标签）。',
  '内容域只能给 1 个：同时像 图像生成 和 视频生成 时，选更贴近标题动作的那个，不要两个都给。',
  '',
  '子主题线索：',
  '网文·情节结构=冲突/伏笔/高潮/结构/主线；网文·爽点与节奏=爽点/期待感/节奏/追读/完读率；网文·人物塑造=人设/角色/主角/配角/反派；',
  '网文·文笔与描写=描写/视角/叙述/台词/表达；网文·世界观设定=世界观/设定/金手指/力量体系；网文·题材与类型=题材/类型/流派；',
  '网文·拆书与案例=拆书/拆解/案例分析；网文·开篇与钩子=开篇/开头/黄金三章；网文·大纲与规划=大纲/细纲/提纲；',
  '网文·签约与推荐=签约/推荐/榜单/编辑；网文·收益与版权=稿费/收益/分成/版权/盗版；网文·作者运营=入行/心态/作者成长/平台生态；',
  'AI·编程与Agent=代码/Agent/Skill/MCP/开源项目；AI·提示词技巧=提示词写法/模板/提问技巧；AI·Skill与工作流=Skill/插件/自动化流程/MCP 搭建；AI·模型与产品=模型发布/评测/对比；AI·角色与二次元=二次元角色/cos 角色；AI·人像与写真=人像/写真/头像；AI·风景与场景=风景/场景/背景；AI·产品与电商=产品图/电商主图；',
  '图像生成·角色与二次元=二次元角色/立绘；图像生成·人像与写真=人像/写真/头像出图；图像生成·风景与场景=风景/场景/背景图；图像生成·产品与电商=产品图/电商主图；',
  '视频生成·角色与二次元=二次元角色动态/漫剧角色；视频生成·人像与写真=数字人/人像视频；视频生成·风景与场景=风景空镜/场景短片；视频生成·产品与电商=产品广告片/电商视频；',
  '设计·PPT与演示=PPT/幻灯片/演示；设计·网页与动效=网页/前端/动效/原型；设计·视觉与海报=海报/排版/封面图/视觉；',
  '视频·剪辑与后期=剪辑/后期/转场；视频·拍摄与运镜=拍摄/运镜/口播/机位；视频·调色与灯光=调色/灯光/布光；',
  '知识·笔记与知识库=知识库/笔记/Obsidian/RAG；知识·学习方法与认知=学习方法/认知/读书；知识·软件与工具=软件安装/建模/办公软件；',
  '生活·心理与成长=心理/成长/情绪；生活·审美与穿搭=穿搭/审美/发型；娱乐·影视与游戏=影视/游戏/动漫解读。',
  '',
  '形态：实操教程=手把手/步骤/保姆级；案例拆解=拆解/拆书/复盘；观点经验=心得/经验/避坑/看法；资讯动态=发布/上线/更新；工具测评=测评/实测/对比。',
  '判不出的轴留空，不要猜；最多 5 个标签。'
].join('\n');

/** 封面图 → data URL；只用于「补全标题判断」，不单独成轴。 */
function coverDataUrl(row) {
  try {
    const o = JSON.parse(row.origin || '{}');
    if (!o.path || !o.files || !o.files.length) return '';
    const file = path.join(o.path, o.files[0]);
    if (!fs.existsSync(file)) return '';
    const ext = path.extname(file).toLowerCase();
    const mime = ext === '.png' ? 'image/png' : 'image/jpeg';
    return 'data:' + mime + ';base64,' + fs.readFileSync(file).toString('base64');
  } catch {
    return '';
  }
}

const visionEnabled = () => !flag('no-vision') && (storedProvider ? !!storedProvider.supports_vision : process.env.TAG_LLM_VISION === '1');

// 全局节流：并发下也保证两次请求至少隔 min-interval（此前这份状态写在调用内，并发时等于没生效）。
let nextAllowed = 0;
async function postWithRetry(target, opts) {
  const now = Date.now();
  const wait = Math.max(0, nextAllowed - now);
  nextAllowed = Math.max(now, nextAllowed) + cfg.minInterval;
  if (wait) await new Promise((r) => setTimeout(r, wait));
  let last = null;
  const waits = [3000, 8000, 15000, 30000, 45000];
  for (let attempt = 0; attempt < waits.length + 1; attempt++) {
    try {
      last = await fetch(target, opts);
    } catch (err) {
      // 网络异常（ECONNRESET 等）也当可重试处理，别让一次抖动掀掉整批
      last = null;
      if (attempt >= waits.length) return null;
      await new Promise((r) => setTimeout(r, waits[attempt]));
      continue;
    }
    if (last.status !== 429 && last.status < 500) return last;
    if (attempt < waits.length) await new Promise((r) => setTimeout(r, waits[attempt]));
  }
  return last;
}

/** 一次对话 → 模型输出的原始文本；失败返回 null（原因已打印）。 */
async function chatText(row, systemText, promptText, cover) {
  const base = storedProvider ? storedProvider.base_url : process.env.TAG_LLM_BASE_URL;
  const key = storedProvider ? storedProvider.api_key : process.env.TAG_LLM_API_KEY;
  const model = storedProvider ? storedProvider.model : process.env.TAG_LLM_MODEL;
  if (!base || !key || !model) {
    console.error('缺少 LLM 配置：设置页里没有默认提供商，也没有 TAG_LLM_BASE_URL / TAG_LLM_API_KEY / TAG_LLM_MODEL');
    return null;
  }
  const api = storedProvider ? (storedProvider.api || 'openai-completions') : 'openai-completions';
  const chatPath = storedProvider ? (storedProvider.chat_path || '') : '';
  const root = base.replace(/\/$/, '');
  // OpenCode Go 之类网关要求带会话头，否则 400 MissingSessionID；对普通 OpenAI 兼容端点无副作用。
  const commonHeaders = {
    'Content-Type': 'application/json',
    'User-Agent': 'atlas-library/1.0',
    'x-opencode-session': 'atlas-' + row.id
  };
  let res;
  let url;
  if (api === 'anthropic-messages') {
    // Anthropic Messages：图片用 base64 source，鉴权头是 x-api-key
    const content = [{ type: 'text', text: promptText }];
    if (cover) {
      const m = /^data:([^;]+);base64,(.+)$/.exec(cover);
      if (m) content.push({ type: 'image', source: { type: 'base64', media_type: m[1], data: m[2] } });
    }
    url = root + (chatPath || '/v1/messages');
    res = await postWithRetry(url, {
      method: 'POST',
      headers: Object.assign({}, commonHeaders, { 'anthropic-version': '2023-06-01', 'x-api-key': key }),
      body: JSON.stringify({ model, max_tokens: 1024, system: systemText, messages: [{ role: 'user', content }] }),
    });
  } else {
    const content = [{ type: 'text', text: promptText }];
    if (cover) content.push({ type: 'image_url', image_url: { url: cover } });
    url = root + (chatPath || '/chat/completions');
    res = await postWithRetry(url, {
      method: 'POST',
      headers: Object.assign({}, commonHeaders, { Authorization: 'Bearer ' + key }),
      body: JSON.stringify({
        model,
        temperature: 0,
        messages: [{ role: 'system', content: systemText }, { role: 'user', content }],
      }),
    });
  }
  if (!res) {
    console.error('LLM 网络错误（已重试）：' + url);
    return null;
  }
  if (!res.ok) {
    console.error('LLM 调用失败：HTTP ' + res.status + ' (' + url + ')');
    return null;
  }
  const data = await res.json();
  return api === 'anthropic-messages'
    ? (Array.isArray(data.content) ? (data.content.find((c) => c.type === 'text') || {}).text : '')
    : (data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content);
}

/** 模型输出 → JSON 对象；容忍 ```json 包裹，解析失败返回 null。 */
function parseJson(raw) {
  try {
    return JSON.parse(String(raw || '').replace(/```(?:json)?/gi, '').trim() || '{}');
  } catch {
    return null;
  }
}

async function classifyWithLlm(row) {
  const allowed = pool.entries.filter((e) => e.axis && e.axis !== 'J' && e.axis !== 'P').map((e) => e.name);
  const promptText = '可选标签（只能从这里选）：' + allowed.join('、') + '\n\n标题：' + row.title +
    '\n摘要：' + clean(row.desc) + '\n\n封面图只用来补全标题/摘要拿不准的内容，不要根据封面猜风格。';
  const raw = await chatText(row, SYSTEM_PROMPT, promptText, visionEnabled() ? coverDataUrl(row) : '');
  if (raw == null) return null;
  const parsed = parseJson(raw);
  if (!parsed) return null;
  let picked = (parsed.tags || []).filter((t) => byName.has(t)).slice(0, cfg.maxTags);
  // 平台来自来源，权威：不信模型的平台选择，统一按 origin 注入。
  const platformTag = platformTagOf(row);
  picked = picked.filter((t) => (byName.get(t) || {}).axis !== 'P');
  if (platformTag) picked.unshift(platformTag);
  const domainTags = picked.filter((t) => (byName.get(t) || {}).axis === 'A');
  const dom = domainTags[0] || '';  // 模型一个域都没给（典型：已失效/纯数字/无信息）→ 无关内容独占，不附平台。
  if (!dom) {
    // --merge（巡检入库即打标）：判不出就整条不动，不把既有标签也清掉。
    if (cfg.merge) return { tags: JSON.parse(row.tags || '[]'), domain: '', subs: [], form: '' };
    return { tags: [T('无关内容')], domain: '无关内容', subs: [], form: '' };
  }
  // 子主题必须属于所选域：跨域的直接丢弃（模型偶尔会给对不上的子主题）；域只留第一个（否则会写出双域）。
  const kept = picked.filter((t) => {
    const e = byName.get(t);
    if (!e) return true;
    if (e.axis === 'A') return t === dom;
    return e.axis !== 'A2' || e.parent === dom;
  });
  const subs = kept.filter((t) => (byName.get(t) || {}).axis === 'A2');
  if (!cfg.merge) return { tags: kept, domain: dom, subs, form: '' };
  // 只换内容轴：平台标签、导入标签、其它轴原样保留。
  const old = JSON.parse(row.tags || '[]');
  const axisOf = (t) => (byName.get(t) || {}).axis;
  // 已有的形态不重掷：只在原本没有 D 时才收模型的 D（补 A 域的那轮，D 全都已经判好）。
  const hasForm = old.some((t) => axisOf(t) === 'D');
  const rest = old.filter((t) => !CONTENT_AXES.has(axisOf(t)) || (hasForm && axisOf(t) === 'D'));
  const incoming = hasForm ? kept.filter((t) => axisOf(t) !== 'D') : kept;
  return { tags: [...new Set([...rest, ...incoming])], domain: dom, subs, form: '' };
}

/* ── 只补内容形态（--only-missing D）────────────────────────────── */
const CONTENT_AXES = new Set(['A', 'A2', 'D']);
const FORM_SET = new Set(pool.entries.filter((e) => e.axis === 'D').map((e) => e.name));
const FORM_HINTS = {
  '实操教程': '手把手教做法、步骤、保姆级、从 0 到 1、演示操作过程',
  '案例拆解': '拆解/复盘某个具体案例、拆书、精读、剖析一篇作品或一个项目',
  '观点经验': '作者表达看法、心得、避坑、经验总结、评价好坏，既没有步骤也没有被剖析的案例',
  '资讯动态': '发布/上线/更新/官宣/新闻/榜单/新功能速报',
  '工具测评': '对某个工具或产品做实测、对比、横评、上手体验'
};

const formPromptLines = (set) => {
  const known = Object.keys(FORM_HINTS).filter((n) => set.has(n));
  const extra = [...set].filter((n) => !FORM_HINTS[n]);
  return [
    ...known.map((n) => n + '=' + FORM_HINTS[n] + '；'),
    // 池里后来补进 D 轴的形态：提示词不能只说 5 个，否则模型永远选不到新词。
    extra.length ? '池里另有这些既有形态，语义吻合就选它们：' + extra.join('、') + '；' : ''
  ].filter(Boolean);
};

const FORM_SYSTEM_PROMPT = [
  '你是中文视频内容的「内容形态」分类器。只输出 JSON：{"form":"标签名"}，不要解释、不要代码块。',
  '从下面这些里选 1 个：',
  ...formPromptLines(FORM_SET),
  '判定顺序（先命中先定）：标题或正文在教方法/给步骤（如何、怎么、教你、技巧、方法、步骤、保姆级）→ 实操教程；',
  '有具体被剖析的作品、项目或账号 → 案例拆解；新品发布/上线/更新/榜单 → 资讯动态；在测某个工具或产品 → 工具测评；',
  '只是作者在讲自己的看法、经验、避坑、好坏评价 → 观点经验；',
  '某个工具/软件/技能的开源或发布 → 工具测评（用户看到它是为了去找它怎么用），其它新闻、榜单、官宣 → 资讯动态；',
  '纯画面作品展示（cos、舞蹈、剪辑作品、AI 画面）→ 作品展示；日常生活记录（vlog、随手拍）→ 日常记录。',
  '判不出就输出 {"form":""}，不要猜。只能输出一个形态。'
].join('\n');

/** 池外命名：不限定词表，给这批「五种形态都不合适」的素材命名一个可复用的新形态。 */
const usedFree = [];
const FREE_FORM_SYSTEM_PROMPT = [
  '你是中文短视频内容的「内容形态」命名器。只输出 JSON：{"form":"形态名"}，不要解释、不要代码块。',
  '这些素材都不属于「教程/拆解/观点/资讯/测评」，你要给它们命名一个更准确的形态。',
  '要求：',
  '1) 形态名 2–6 个汉字，是能复用到成百上千条素材的类别，不是这条视频的标题摘要；',
  '2) 描述「这条内容以什么方式呈现」，不是它讲什么题材（cos、舞蹈、穿搭、萌宠是题材，不是形态）；',
  '3) 优先复用下面已经用过的形态名；语义与既有形态之一相同的，直接用既有名字；',
  '4) 实在归不了类（纯画面、无信息标题、已失效）→ {"form":""}。',
  '已用过的形态名：{USED}'
].join('\n');

async function classifyFormWithLlm(row) {
  const old = JSON.parse(row.tags || '[]');
  const domain = old.find((t) => (byName.get(t) || {}).axis === 'A') || '';
  const parts = ['内容域：' + (domain || '(未知)'), '标题：' + row.title, '摘要：' + clean(row.desc)];
  if (row.bodyExcerpt) parts.push('正文节选：' + row.bodyExcerpt);
  const systemText = cfg.free
    ? FREE_FORM_SYSTEM_PROMPT.replace('{USED}', usedFree.slice(-40).join('、') || '(暂无)')
    : FORM_SYSTEM_PROMPT;
  const raw = await chatText(row, systemText, parts.join('\n'), visionEnabled() ? coverDataUrl(row) : '');
  if (raw == null) return null;
  const parsed = parseJson(raw);
  if (!parsed) return null;
  let form = String(parsed.form || (Array.isArray(parsed.tags) ? parsed.tags[0] : '') || '').trim();
  if (cfg.free) {
    // 自由命名只落 dump，不写库：新词先聚类、再决定入不入池（否则池会被一次性污染）。
    form = form.slice(0, 6);
    if (form && !usedFree.includes(form)) usedFree.push(form);
    return { id: row.id, title: row.title.slice(0, 50), old, tags: old, domain, subs: [], form };
  }
  if (form && !FORM_SET.has(form)) form = ''; // 模型自造名 → 当判不出，绝不写池外标签
  // 只并 D：P/A/A2/池外标签原样保留；判不出则整组不动。
  const tags = mergeAxisTag(pool, old, 'D', form);
  return { id: row.id, title: row.title.slice(0, 50), old, tags, domain, subs: [], form };
}

/* ── 题材（A2 子主题）通道：--topics ───────────────────────────── */
const TOPIC_SYSTEM_PROMPT = [
  '你是中文视频内容的「题材」标注器。只输出 JSON：{"topics":["题材名"]}，不要解释、不要代码块。',
  '内容域：{DOMAIN}',
  '可选题材（只能从这里选）：{ALLOWED}',
  '选 1–2 个最贴近的题材；题材必须属于该内容域；判不出就输出 {"topics":[]}，不要猜。'
].join('\n');

/** 容易混的题材给一句判据；没列出的题材只给名字。 */
const TOPIC_HINTS = {
  'AI·提示词技巧': '怎么写好提示词：prompt 写法、模板、提问技巧、提示词改写',
  'AI·Skill与工作流': '做可复用的产物：Skill、插件、自动化流程、agent 工作流、MCP 搭建',
  'AI·工具教程': '教怎么用某个 AI 软件/工具：Claude Code、某 AI 应用、某网站的操作步骤',
  'AI·编程与Agent': '写代码、写 agent、调用模型 API、开源项目',
  'AI·模型与产品': '某个模型/产品的评测、发布会、能力对比',
  'AI·行业与职业': '谈 AI 这个行业/这件事本身：AI 科普、AI 入门、AI 与职业、AI 变现、AI 对行业的影响'
};

/** 池外命名：先发现「这批素材到底在讲什么」，再决定要不要进池。 */
const FREE_TOPIC_SYSTEM_PROMPT = [
  '你是中文视频内容的「题材」命名器。只输出 JSON：{"topics":["题材名"]}，不要解释、不要代码块。',
  '这批素材的形态都是「作品展示」，内容域是 {DOMAIN}。',
  '要求：',
  '1) 题材名 2–6 个汉字，是能复用到成百上千条素材的类别（如 舞蹈、萌宠、穿搭、旅拍风景、搞笑玩梗），不是这条视频的标题摘要；',
  '2) 描述「它讲的是什么」（对象），不是「以什么方式呈现」（那是形态，已经标好了）；',
  '3) 优先复用已用过的题材名；',
  '4) 1–2 个；归不了类 → {"topics":[]}。',
  '已用过的题材名：{USED}'
].join('\n');

const usedTopics = [];

async function classifyTopicsWithLlm(row) {
  const old = JSON.parse(row.tags || '[]');
  const domain = old.find((t) => (byName.get(t) || {}).axis === 'A') || '';
  const allowed = pool.entries.filter((e) => e.axis === 'A2' && e.parent === domain && e.name !== cfg.replaceTopic);
  // 这个域没有题材：整条跳过。否则模型只能编造，编出来的全被 parent 校验丢掉，
  // 写库时那条 `[...old.filter(不是 A2), ...picked]` 会把素材原有的题材一起清掉（ADR 0030）。
  if (!cfg.free && !allowed.length) return { id: row.id, title: row.title.slice(0, 50), old, tags: old, domain, subs: [], form: '', topics: [], skippedNoTopicPool: true };
  const shortToFull = new Map(allowed.map((e) => [e.label || e.name.split('·').pop(), e.name]));
  const parts = ['标题：' + row.title, '摘要：' + clean(row.desc)];
  if (row.bodyExcerpt) parts.push('正文节选：' + row.bodyExcerpt);
  const allowedText = [...shortToFull.keys()].map((n) => (TOPIC_HINTS[n] ? n + '=' + TOPIC_HINTS[n] : n)).join('、') || '(无)';
  const systemText = cfg.free
    ? FREE_TOPIC_SYSTEM_PROMPT.replace('{DOMAIN}', domain || '(未知)')
      .replace('{USED}', usedTopics.slice(-40).join('、') || '(暂无)')
    : TOPIC_SYSTEM_PROMPT.replace('{DOMAIN}', domain || '(未知)')
      .replace('{ALLOWED}', allowedText);
  const raw = await chatText(row, systemText, parts.join('\n'), visionEnabled() ? coverDataUrl(row) : '');
  if (raw == null) return null;
  const parsed = parseJson(raw);
  if (!parsed) return null;
  const got = (Array.isArray(parsed.topics) ? parsed.topics : []).map((t) => String(t || '').trim()).filter(Boolean);
  if (cfg.free) {
    const named = [...new Set(got)].slice(0, 2);
    for (const n of named) if (!usedTopics.includes(n)) usedTopics.push(n);
    return { id: row.id, title: row.title.slice(0, 50), old, tags: old, domain, subs: named, form: '', topics: named };
  }
  const picked = [];
  for (const t of got) {
    // 短名 → 全名；模型偶尔直接给全名，也要校验 parent 属于本域（跨域题材一律丢弃）。
    const full = shortToFull.get(t) || ((byName.get(t) || {}).parent === domain ? t : '');
    if (full && !picked.includes(full)) picked.push(full);
    if (picked.length >= 2) break;
  }
  const tags = cfg.replaceTopic ? replaceTopicSlot(old, picked, cfg.replaceTopic) : [...old.filter((t) => (byName.get(t) || {}).axis !== 'A2'), ...picked];
  return { id: row.id, title: row.title.slice(0, 50), old, tags, domain, subs: picked, form: '', topics: picked };
}

/** 只重判某个题材槽位：别的题材原样保留，只把被换掉的那个替换/删掉。 */
function replaceTopicSlot(old, picked, slot) {
  const keep = old.filter((t) => (byName.get(t) || {}).axis === 'A2' && t !== slot);
  const merged = [...new Set([...keep, ...picked])].slice(0, 2);
  return [...old.filter((t) => (byName.get(t) || {}).axis !== 'A2'), ...merged];
}

/* ── 主流程 ─────────────────────────────────────────────────────── */
const dbFile = path.join(LIB, 'atlas.sqlite');
if (!fs.existsSync(dbFile)) {
  console.error('找不到数据库：' + dbFile);
  process.exit(1);
}

/* ── 回滚：按快照把旧标签写回去 ─────────────────────────────────── */
if (opt('restore')) {
  const file = opt('restore');
  if (!fs.existsSync(file)) {
    console.error('快照不存在：' + file);
    process.exit(1);
  }
  const lines = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map(JSON.parse);
  let n = 0;
  for (const row of lines) {
    if (!row.id || !Array.isArray(row.old)) continue;
    const res = await fetch(BASE + '/api/assets/' + encodeURIComponent(row.id), {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tags: row.old }),
    });
    if (!res.ok) {
      console.error('回滚失败 ' + row.id + '：HTTP ' + res.status);
      process.exit(1);
    }
    n += 1;
  }
  console.log('已回滚 ' + n + ' 条 -> ' + file);
  await new Promise((r) => setTimeout(r, 150));
  process.exit(0);
}

/* ── 应用人工修正：TSV 每行 id<TAB>标签1,标签2 ─────────────────── */
if (opt('fix')) {
  const file = opt('fix');
  if (!fs.existsSync(file)) {
    console.error('修正文件不存在：' + file);
    process.exit(1);
  }
  const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/).filter((l) => l && !l.startsWith('#'));
  let n = 0;
  for (const line of lines) {
    const [id, tags] = line.split('\t');
    if (!id || !tags) continue;
    const res = await fetch(BASE + '/api/assets/' + encodeURIComponent(id), {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tags: tags.split(',').map((s) => s.trim()).filter(Boolean) }),
    });
    if (!res.ok) {
      console.error('修正失败 ' + id + '：HTTP ' + res.status);
      process.exit(1);
    }
    n += 1;
  }
  console.log('已修正 ' + n + ' 条 -> ' + file);
  // 等 undici 的连接收尾再退出，否则 Windows 上会在退出瞬间抛 libuv 断言。
  await new Promise((r) => setTimeout(r, 150));
  process.exit(0);
}

/* ── 按 dump 落库：每行 {id, form}，只并 D ─────────────────────── */
if (cfg.applyDump) {
  const file = cfg.applyDump;
  if (!fs.existsSync(file)) {
    console.error('dump 不存在：' + file);
    process.exit(1);
  }
  const lines = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean)
    .map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
  const db2 = new DatabaseSync(dbFile, { readOnly: true });
  const pick = db2.prepare('SELECT id,title,tags FROM assets WHERE id=?');
  const snapshot = [];
  const changedDump = [];
  let applied = 0;
  let skipped = 0;
  let failed = 0;
  for (let i = 0; i < lines.length; i += 40) {
    for (const row of lines.slice(i, i + 40)) {
      const form = String(row.form || '').trim();
      const cur = pick.get(row.id);
      if (!form || !FORM_SET.has(form) || !cur) { skipped += 1; continue; }
      const old = JSON.parse(cur.tags || '[]');
      const tags = mergeAxisTag(pool, old, 'D', form);
      if (tags.slice().sort().join('|') === old.slice().sort().join('|')) { skipped += 1; continue; }
      if (cfg.dryRun) {
        applied += 1;
        changedDump.push({ id: cur.id, title: cur.title, old, tags, form });
        continue;
      }
      try {
        const res = await fetch(BASE + '/api/assets/' + encodeURIComponent(cur.id), {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ tags }),
        });
        if (!res.ok) { failed += 1; console.error('写入失败 ' + cur.id + '：HTTP ' + res.status); continue; }
        snapshot.push({ id: cur.id, title: cur.title, old });
        changedDump.push({ id: cur.id, title: cur.title, old, tags, form });
        applied += 1;
      } catch (err) {
        failed += 1;
        console.error('写入失败 ' + cur.id + '：' + (err && err.message));
      }
    }
    if (!cfg.dryRun) console.log('applied ' + applied + '/' + Math.min(i + 40, lines.length));
  }
  db2.close();
  const snapFile = opt('snapshot', path.join(ROOT, '.tmp', 'form-apply-snapshot-' + new Date().toISOString().slice(0, 10) + '.jsonl'));
  if (!cfg.dryRun && snapshot.length) fs.writeFileSync(snapFile, snapshot.map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf8');
  if (cfg.dump) fs.writeFileSync(cfg.dump, changedDump.map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf8');
  console.log('apply-dump：已并入 ' + applied + ' 条、跳过 ' + skipped + ' 条、失败 ' + failed + ' 条' + (cfg.dryRun ? '（dry-run）' : '；快照 ' + snapFile));
  await new Promise((r) => setTimeout(r, 150));
  process.exit(0);
}

const db = new DatabaseSync(dbFile, { readOnly: true });
let rows = db.prepare("SELECT id,title,desc,origin,tags,importBatch,substr(coalesce(body,''),1,1200) AS bodyExcerpt FROM assets WHERE deletedAt IS NULL AND collection='视频转录' ORDER BY id").all();
// LLM 配置：设置页（SQLite meta）优先，环境变量兜底。设置页的 key 不回传浏览器，但本地工具直接读库。
let storedProvider = null;
try {
  const row = db.prepare("SELECT value FROM meta WHERE key='llm_providers'").get();
  if (row && row.value) {
    const list = JSON.parse(row.value).providers || [];
    const def = list.find((p) => p.is_default) || list[0];
    if (def && def.base_url && def.api_key) storedProvider = def;
  }
} catch {}
db.close();
const onlyIds = (opt('ids', '') || '').split(/[,\s]+/).map((s) => s.trim()).filter(Boolean);
if (onlyIds.length) {
  const keep = new Set(onlyIds);
  rows = rows.filter((r) => keep.has(r.id));
}
// 只打某一批导入的（增量导入后补标签用）。
const wantBatch = opt('batch', '');
if (wantBatch) rows = rows.filter((r) => r.importBatch === wantBatch);
// 只补某一轴：挑没有该轴标签的素材；`无关内容` 按定义没有形态，不参与，单独计数。
let skippedJunk = 0;
if (cfg.onlyMissing) {
  const before = rows.length;
  const axisOf = (t) => (byName.get(t) || {}).axis;
  if (cfg.rejudge) {
    // 形态重判：不要求「缺该轴」，直接对选中的素材重判（其它轴标签原样保留）。
    rows = rows.filter((r) => !JSON.parse(r.tags || '[]').includes('无关内容'));
    console.log('重判 ' + cfg.onlyMissing + ' 轴：' + rows.length + ' 条（原 ' + before + '）；无关内容 ' + skippedJunk + ' 条不参与');
  } else {
    rows = rows.filter((r) => {
      const tags = JSON.parse(r.tags || '[]');
      if (tags.includes('无关内容')) { skippedJunk += 1; return false; }
      return !tags.some((t) => axisOf(t) === cfg.onlyMissing);
    });
    console.log('只补 ' + cfg.onlyMissing + ' 轴：待补 ' + rows.length + ' 条；已有该轴 ' +
      (before - rows.length - skippedJunk) + ' 条、无关内容 ' + skippedJunk + ' 条不参与');
  }
}
// 只挑域内没有任何题材的素材。
if (cfg.lacksTopic) {
  const before = rows.length;
  rows = rows.filter((r) => !JSON.parse(r.tags || '[]').some((t) => (byName.get(t) || {}).axis === 'A2'));
  console.log('只挑没有题材的：' + rows.length + ' 条（原 ' + before + '）');
}
// 只挑带某个标签的素材（题材补标按形态挑，例如 --has 作品展示,生活与娱乐）。
if (cfg.hasTag) {
  const before = rows.length;
  const want = cfg.hasTag.split(',').map((s) => s.trim()).filter(Boolean);
  rows = rows.filter((r) => { const t = JSON.parse(r.tags || '[]'); return want.every((w) => t.includes(w)); });
  console.log('只挑带「' + want.join(' + ') + '」的：' + rows.length + ' 条（原 ' + before + '）');
}
if (cfg.offset) rows = rows.slice(cfg.offset);
if (cfg.limit) rows = rows.slice(0, cfg.limit);

async function processOne(row) {
  const r = cfg.source !== 'llm' ? classifyRow(row)
    : cfg.topics ? await classifyTopicsWithLlm(row)
    : cfg.onlyMissing === 'D' ? await classifyFormWithLlm(row)
    : await classifyWithLlm(row);
  if (!r) return null;
  return { id: row.id, title: row.title.slice(0, 50), old: JSON.parse(row.tags || '[]'), ...r };
}

const results = [];
// 断点文件：每完成一条追加一行完整结果；重跑时已有的直接跳过。
const resumeFile = opt('resume', '');
if (resumeFile && fs.existsSync(resumeFile)) {
  for (const line of fs.readFileSync(resumeFile, 'utf8').split('\n').filter(Boolean)) {
    try { results.push(JSON.parse(line)); } catch {}
  }
  const doneIds = new Set(results.map((r) => r.id));
  const before = rows.length;
  rows = rows.filter((r) => !doneIds.has(r.id));
  console.log('断点恢复：已完成 ' + doneIds.size + ' 条，剩余 ' + rows.length + ' 条（本段原 ' + before + '）');
}
if (cfg.source === 'llm' && cfg.concurrency > 1) {
  // LLM 是网络调用：开 N 路并发，失败不中断，最后统一报告。
  let cursor = 0;
  let completed = 0;
  const failed = [];
  async function worker() {
    while (cursor < rows.length) {
      const row = rows[cursor++];
      const r = await processOne(row);
      if (!r) { failed.push(row.id); continue; }
      results.push(r);
      completed += 1;
      if (resumeFile) fs.appendFileSync(resumeFile, JSON.stringify(r) + '\n', 'utf8');
      if (completed % 50 === 0) console.log('进度 ' + completed + '/' + rows.length);
    }
  }
  await Promise.all(Array.from({ length: Math.min(cfg.concurrency, rows.length) }, worker));
  if (failed.length) {
    console.log('失败 ' + failed.length + ' 条：' + failed.join(', '));
    const outFailed = opt('failed-out', '');
    if (outFailed) fs.writeFileSync(outFailed, failed.join('\n'), 'utf8');
  }
} else {
  for (const row of rows) {
    const r = await processOne(row);
    if (!r) {
      console.error('打标失败：' + row.id);
      process.exit(2);
    }
    results.push(r);
  }
}

const changed = results.filter((r) => {
  const a = r.old.slice().sort().join('|');
  const b = r.tags.slice().sort().join('|');
  return a !== b;
});

const dist = {};
for (const r of results) for (const t of r.tags) dist[t] = (dist[t] || 0) + 1;
const domainCounts = {};
for (const r of results) domainCounts[r.domain || '(无)'] = (domainCounts[r.domain || '(无)'] || 0) + 1;
// 只补形态时最关心：模型给了什么、判不出的有多少。
const formCounts = {};
for (const r of results) formCounts[r.form || '(判不出)'] = (formCounts[r.form || '(判不出)'] || 0) + 1;
const topicCounts = {};
for (const r of results) for (const t of r.topics || []) topicCounts[t] = (topicCounts[t] || 0) + 1;

let calib = null;
if (cfg.calib && fs.existsSync(cfg.calib)) {
  const idFile = path.join(path.dirname(cfg.calib), 'bili-calib-200-ids.tsv');
  const idxToId = new Map();
  if (fs.existsSync(idFile)) {
    for (const line of fs.readFileSync(idFile, 'utf8').split(/\r?\n/)) {
      const [idx, id] = line.split('\t');
      if (idx !== undefined && id) idxToId.set(Number(idx), id);
    }
  }
  const byId = new Map(results.map((r) => [r.id, r]));
  const labels = new Map();
  for (const line of fs.readFileSync(cfg.calib, 'utf8').split(/\r?\n/)) {
    if (!line || line.startsWith('#')) continue;
    const [idx, domain, subs] = line.split('\t');
    const id = idxToId.get(Number(idx));
    if (!id) continue;
    labels.set(id, { domain, subs: (subs || '').split(',').filter(Boolean) });
  }
  let n = 0, domainHit = 0, subHit = 0, subTotal = 0, subPred = 0;
  const mismatches = [];
  for (const [id, lab] of labels) {
    const r = byId.get(id);
    if (!r) continue;
    n += 1;
    if (lab.domain === r.domain) domainHit += 1;
    else if (mismatches.length < 40) mismatches.push({ title: r.title, label: lab.domain, pred: r.domain });
    const pred = new Set(r.subs || []);
    const truth = new Set(lab.subs || []);
    subHit += [...truth].filter((t) => pred.has(t)).length;
    subTotal += truth.size;
    subPred += pred.size;
  }
  calib = {
    n,
    domainAgree: n ? +(domainHit / n * 100).toFixed(1) : 0,
    subRecall: subTotal ? +(subHit / subTotal * 100).toFixed(1) : 0,
    subPrecision: subPred ? +(subHit / subPred * 100).toFixed(1) : 0,
    mismatches,
  };
}

const report = {
  generatedAt: new Date().toISOString(),
  source: cfg.source,
  onlyMissing: cfg.onlyMissing || null,
  skippedJunk,
  total: results.length,
  changed: changed.length,
  domainCounts,
  formCounts,
  topicCounts,
  dist: Object.entries(dist).sort((a, b) => b[1] - a[1]),
  calib,
  sample: results.slice(0, 10).map((r) => ({ title: r.title, old: r.old, next: r.tags })),
};
fs.mkdirSync(path.dirname(cfg.out), { recursive: true });
fs.writeFileSync(cfg.out, JSON.stringify(report, null, 2), 'utf8');
if (cfg.dump) {
  const lines = results.map((r) => JSON.stringify({ id: r.id, title: r.title, domain: r.domain, subs: r.subs, form: r.form, topics: r.topics, tags: r.tags, old: r.old }));
  fs.writeFileSync(cfg.dump, lines.join('\n'), 'utf8');
}
console.log('total=' + results.length + ' changed=' + changed.length + ' -> ' + cfg.out);
console.log('domain:', JSON.stringify(domainCounts));
if (cfg.onlyMissing) console.log('form:', JSON.stringify(formCounts));
if (cfg.topics) console.log('topics:', JSON.stringify(Object.entries(topicCounts).sort((a, b) => b[1] - a[1])));
if (calib) console.log('calib:', JSON.stringify(calib));

if (!cfg.dryRun) {
  let writeFailed = 0;
  // 只写有变化的：判不出的条目写回原值只是白跑一趟 PATCH。
  for (let i = 0; i < changed.length; i += 40) {
    const batch = changed.slice(i, i + 40);
    for (const r of batch) {
      try {
        const res = await fetch(BASE + '/api/assets/' + encodeURIComponent(r.id), {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ tags: r.tags }),
        });
        if (!res.ok) { writeFailed += 1; console.error('写入失败 ' + r.id + '：HTTP ' + res.status); }
      } catch (err) {
        writeFailed += 1;
        console.error('写入失败 ' + r.id + '：' + (err && err.message));
      }
    }
    console.log('written ' + Math.min(i + 40, changed.length) + '/' + changed.length);
  }
  if (writeFailed) console.log('写入失败合计 ' + writeFailed + ' 条（可用 --resume 重跑补齐）');
}

