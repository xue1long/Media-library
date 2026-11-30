// 打标池：每个集合引用一个池文件，池是「这个集合允许出现的标签字符串清单」。
// 标签本身仍是 assets.tags 里的字符串（没有 tags 表，见 CONTEXT.md），
// 所以池只做三件事：校验写入、给 UI 提供候选、给 audit 提供口径。
// 文档：docs/tagging-pools.md
import fs from 'node:fs';
import path from 'node:path';

const MAX_TAGS_PER_ASSET = 40; // 与 api.mjs PATCH 的上限一致

/** 池文件里标签名的清洗：去空白、去空、去重。 */
export function normalizeTags(list) {
  const out = [];
  const seen = new Set();
  for (const raw of Array.isArray(list) ? list : []) {
    const name = String(raw ?? '').trim();
    if (!name || seen.has(name)) continue;
    seen.add(name);
    out.push(name);
  }
  return out.slice(0, MAX_TAGS_PER_ASSET);
}

/**
 * 只并一个轴的标签：其它轴原样保留，摘掉该轴旧值后只加新值。
 * name 为空（判不出）→ 原样返回，调用方据此判断「没有变化」。
 */
export function mergeAxisTag(pool, tags, axis, name) {
  const list = Array.isArray(tags) ? tags : [];
  if (!name) return list.slice();
  const axisOf = (t) => (pool && pool.byName.get(t) ? pool.byName.get(t).axis : '');
  return [...list.filter((t) => axisOf(t) !== axis), name];
}

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    if (err && err.code === 'ENOENT') return fallback;
    throw new Error('无法读取池文件 ' + file + '：' + err.message);
  }
}

/** 池文件 → 内存表示。结构错误在启动时就要炸，不能等到用户打标那一刻。 */
function normalizePool(raw, file) {
  const entries = [];
  const seen = new Set();
  for (const item of Array.isArray(raw.tags) ? raw.tags : []) {
    const name = String(typeof item === 'string' ? item : item && item.name || '').trim();
    if (!name || seen.has(name)) continue;
    seen.add(name);
    entries.push({
      name,
      label: item && item.label ? String(item.label) : '',
      axis: item && item.axis ? String(item.axis) : '',
      parent: item && item.parent ? String(item.parent) : '',
      addedBy: item && item.added_by ? String(item.added_by) : '',
      sort: Number(item && item.sort_order) || (entries.length + 1) * 10
    });
  }
  const patternsText = (Array.isArray(raw.patterns) ? raw.patterns : []).map(String);
  const patterns = patternsText.map((p) => {
    try {
      return new RegExp(p);
    } catch (err) {
      throw new Error('池 ' + file + ' 的正则无效 ' + JSON.stringify(p) + '：' + err.message);
    }
  });
  const byName = new Map(entries.map((e) => [e.name, e]));
  const aliasesRaw = raw.aliases && typeof raw.aliases === 'object' ? raw.aliases : {};
  const aliases = {};
  for (const [from, to] of Object.entries(aliasesRaw)) {
    const target = String(to);
    if (!byName.has(target)) {
      throw new Error('池 ' + file + ' 的别名「' + from + '」指向不存在的标签「' + target + '」');
    }
    aliases[String(from)] = target;
  }
  return {
    file,
    name: raw.name || path.basename(file, '.json'),
    comment: raw._comment || '',
    priority: Array.isArray(raw._priority) ? raw._priority.map(String) : [],
    entries,
    byName,
    aliases,
    patterns,
    patternsText
  };
}

export function createPools({ dir }) {
  const manifestPath = path.join(dir, 'pools.json');
  const cache = new Map();
  let manifest = null;

  function getManifest() {
    if (manifest) return manifest;
    const raw = readJson(manifestPath, { default: '', collections: {} });
    manifest = {
      default: String(raw.default || ''),
      collections: raw.collections && typeof raw.collections === 'object' ? raw.collections : {}
    };
    return manifest;
  }

  function load(file) {
    if (!file) return null;
    if (cache.has(file)) return cache.get(file);
    const pool = normalizePool(readJson(path.join(dir, file), null), file);
    cache.set(file, pool);
    return pool;
  }

  function fileFor(collection) {
    const m = getManifest();
    return m.collections[collection] || m.default || '';
  }

  function poolFor(collection) {
    return load(fileFor(collection));
  }

  function allows(pool, tag) {
    return !!pool && (pool.byName.has(tag) || pool.patterns.some((re) => re.test(tag)));
  }

  /** 旧名 → 新名。改名不断链：读入、写入、筛选都先过这一层。 */
  function canonical(pool, tag) {
    return pool && pool.aliases && pool.aliases[tag] ? pool.aliases[tag] : tag;
  }

  /** 现场新建的标签写回池文件：原子替换，末尾追加，保持文件可 diff。 */
  function appendTag(file, pool, tag) {
    const next = { name: pool.name, patterns: pool.patternsText, tags: pool.entries.map(normalizeEntry) };
    if (pool.comment) next._comment = pool.comment;
    if (pool.priority.length) next._priority = pool.priority;
    if (Object.keys(pool.aliases).length) next.aliases = pool.aliases;
    next.tags.push({ name: tag, sort_order: (pool.entries.length + 1) * 10, added_by: 'manual' });
    writePoolFile(file, next);
    const entry = { name: tag, label: '', axis: '', addedBy: 'manual', sort: next.tags[next.tags.length - 1].sort_order };
    pool.entries.push(entry);
    pool.byName.set(tag, entry);
  }

  function normalizeEntry(e) {
    const out = { name: e.name };
    if (e.label) out.label = e.label;
    if (e.axis) out.axis = e.axis;
    if (e.parent) out.parent = e.parent;
    if (e.addedBy) out.added_by = e.addedBy;
    out.sort_order = e.sort;
    return out;
  }

  function writePoolFile(file, data) {
    const target = path.join(dir, file);
    const tmp = target + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', 'utf8');
    fs.renameSync(tmp, target);
  }

  /**
   * 一次标签写入的裁决。
   * - 池内标签、正则命中的生成标签（如 MJ v8.2）：放行
   * - 素材上已有的池外标签（导入/历史遗留）：放行且不污染池
   * - 真正新增的池外标签：写回池文件后放行（Q3：人工现场新建自动入池）
   */
  function reconcile(collection, currentTags, nextTags) {
    const file = fileFor(collection);
    const pool = load(file);
    const current = new Set(normalizeTags(currentTags).map((t) => canonical(pool, t)));
    const tags = [];
    for (const raw of normalizeTags(nextTags)) {
      const tag = canonical(pool, raw);
      if (tags.indexOf(tag) === -1) tags.push(tag);
    }
    const added = [];
    if (pool) {
      for (const tag of tags) {
        if (allows(pool, tag) || current.has(tag)) continue;
        appendTag(file, pool, tag);
        added.push(tag);
      }
    }
    return { tags, added, pool: pool ? pool.name : '' };
  }

  /** GET /api/pools：UI 用「集合当前池」排序展示，而不是全库频次 top-14。 */
  function describe() {
    const m = getManifest();
    const files = new Set([m.default, ...Object.values(m.collections)].filter(Boolean));
    const pools = {};
    for (const file of files) {
      const p = load(file);
      if (!p) continue;
      pools[file] = {
        name: p.name,
        tags: p.entries.slice().sort((a, b) => a.sort - b.sort).map((e) => e.name),
        labels: Object.fromEntries(p.entries.map((e) => [e.name, e.label])),
        axes: Object.fromEntries(p.entries.filter((e) => e.axis).map((e) => [e.name, e.axis])),
        parents: Object.fromEntries(p.entries.filter((e) => e.parent).map((e) => [e.name, e.parent])),
        aliases: p.aliases,
        priority: p.priority,
        patterns: p.patternsText
      };
    }
    return { default: m.default, collections: m.collections, pools };
  }

  return { fileFor, poolFor, allows, reconcile, describe, getManifest };
}
