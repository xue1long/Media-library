// 把「MJ Prompt Generator」仓库里的社区样本与自建素材导进本库，并把图片复制进库。
// 数据源只读；图片复制到 library/gallery/mj 下（唯一权威在库内，之后可删原仓库）。
// 一个样本的 4 张成图 = 一条素材的 4 帧（ADR 0002）；styles/subjects/topics 作为扁平标签。
//
//   node tools/import-mj.mjs            正常导入
//   node tools/import-mj.mjs --dry-run  只统计，不写库不复制
import fs from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  openDb, maxAssetNumber, insertAsset, transaction, ensureCollection, localIso
} from '../server/db.mjs';
import { createItem, itemRelDir, nextId as nextAssetId } from '../server/assetdir.mjs';

const SAMPLE_COLLECTION = 'MJ 社区样本';
const MATERIAL_COLLECTION = '我的素材';
const SAMPLE_SOURCE_URL = 'https://www.midjourney.com/explore?tab=top';

let sharpPromise = null;
function loadSharp() {
  if (!sharpPromise) sharpPromise = import('sharp').then((m) => m.default).catch(() => null);
  return sharpPromise;
}

function titleOf(text, max = 40) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  if (!clean) return '(未命名)';
  return clean.length > max ? clean.slice(0, max) + '…' : clean;
}

function tagList(...groups) {
  const out = [];
  for (const group of groups) {
    for (const value of group || []) {
      const text = String(value || '').trim();
      if (text && !out.includes(text)) out.push(text);
    }
  }
  return out.slice(0, 40);
}

function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}

// 一素材一目录（ADR 0028）：第 0 帧在根，其余帧进 frames/；缩略图加 thumb- 前缀跟着帧走。
function frameName(rel, index) {
  const base = path.basename(rel);
  return index === 0 ? base : path.posix.join('frames', base);
}
function frameThumbName(rel, index) {
  const base = 'thumb-' + path.basename(rel);
  return index === 0 ? base : path.posix.join('frames', base);
}

export async function importMj({
  mjRoot, libraryDir, dryRun = false, now = new Date(), reportDir = null, samplesOnly = false
} = {}) {
  const mj = path.resolve(mjRoot);
  const exploreDir = path.join(mj, 'public', 'explore');
  const materialsDir = path.join(mj, 'public', 'materials');

  const explore = YAML.parse(fs.readFileSync(path.join(mj, 'config', 'explore.yaml'), 'utf8'));
  const tagsById = readJson(path.join(mj, 'config', 'explore-tags.json'), {});
  const jobs = Array.isArray(explore.jobs) ? explore.jobs : [];
  const license = (explore.source && explore.source.license) || '已获许可，可分发（署名 + 回链原站）';

  const itemsDir = path.join(mj, 'data', 'materials', 'items');
  // samplesOnly：来源监控只管被监控的榜，不去碰自己写的「我的素材」。
  const itemFiles = !samplesOnly && fs.existsSync(itemsDir)
    ? fs.readdirSync(itemsDir).filter((f) => f.endsWith('.json'))
    : [];
  const materials = [];
  const deletedMaterials = [];
  for (const file of itemFiles) {
    if (file.endsWith('.deleted.json')) { deletedMaterials.push(file.replace('.json', '')); continue; }
    const item = readJson(path.join(itemsDir, file), null);
    if (!item || !item.id) continue;
    if (item.deletedAt) { deletedMaterials.push(item.id); continue; }
    materials.push(item);
  }

  const db = openDb(libraryDir);
  const report = {
    source: { exploreYaml: jobs.length, samplesOnDisk: 0, materials: materials.length, materialsDeleted: deletedMaterials.length },
    samples: { imported: 0, skippedDup: 0, skippedNoImage: 0, frames: 0 },
    materials: { imported: 0, skippedDup: 0, skippedNoImage: 0, frames: 0 },
    copied: 0, files: 0, missingFiles: [], noImageIds: [], yamlWithoutDisk: [], diskWithoutYaml: [], bytes: 0
  };
  const sharp = await loadSharp();

  // 按 <id>_<n>.webp 在磁盘上找回帧文件（YAML 里可能没记）。
  function discover(id, sub) {
    const dir = path.join(exploreDir, sub);
    if (!fs.existsSync(dir)) return [];
    const prefix = id + '_';
    return fs.readdirSync(dir)
      .filter((name) => name.startsWith(prefix) && name.endsWith('.webp'))
      .sort((a, b) => Number(a.slice(prefix.length, -5)) - Number(b.slice(prefix.length, -5)))
      .map((name) => path.posix.join(sub, name));
  }

  const known = new Set();
  for (const row of db.prepare("SELECT origin FROM assets WHERE origin LIKE '%\"system\":\"mj-%'").all()) {
    try {
      const origin = JSON.parse(row.origin);
      if (origin.id) known.add(origin.id);
    } catch {}
  }

  // 图片先复制、元数据最后成批入库：中断时最多多出几个没被引用的文件，不会出现指向空文件的条目。
  let pending = [];
  function flush() {
    if (!pending.length) return;
    transaction(db, () => {
      for (const row of pending) insertAsset(db, row);
    });
    pending = [];
  }

  // 磁盘上实际有哪些样本目录（按文件名前缀反推）
  const diskIds = new Set();
  for (const sub of ['mid', 'thumbs']) {
    const dir = path.join(exploreDir, sub);
    if (!fs.existsSync(dir)) continue;
    for (const name of fs.readdirSync(dir)) {
      const m = /^(.+?)_\d+\.webp$/.exec(name);
      if (m) diskIds.add(m[1]);
    }
  }
  report.source.samplesOnDisk = diskIds.size;
  for (const job of jobs) if (job.id && !diskIds.has(job.id)) report.yamlWithoutDisk.push(job.id);
  const yamlIds = new Set(jobs.map((j) => j.id));
  for (const id of diskIds) if (!yamlIds.has(id)) report.diskWithoutYaml.push(id);

  const batchId = 'mj-' + localIso(now).slice(0, 10);

  async function addSample(job) {
    const tags = tagsById[job.id] || {};
    // YAML 里偶尔没有 mids（采集时漏写），磁盘上却有图：按 <id>_<n>.webp 补出来。
    let mids = (job.mids || []).filter((rel) => fs.existsSync(path.join(exploreDir, rel)));
    let thumbRels = (job.thumbs || []).filter((rel) => fs.existsSync(path.join(exploreDir, rel)));
    if (!mids.length) mids = discover(job.id, 'mid');
    if (!thumbRels.length) thumbRels = discover(job.id, 'thumbs');
    if (!mids.length) { report.samples.skippedNoImage += 1; if (report.noImageIds.length < 50) report.noImageIds.push(job.id); return; }
    const files = [];
    const thumbs = [];
    const copyFiles = [];
    let bytes = 0;
    for (let i = 0; i < mids.length; i += 1) {
      const midRel = mids[i];
      const thumbRel = thumbRels[i] || null;
      const srcMid = path.join(exploreDir, midRel);
      const name = frameName(midRel, i);
      bytes += fs.statSync(srcMid).size;
      files.push(name);
      copyFiles.push({ name, linkFrom: srcMid });
      report.files += 1;
      if (thumbRel) {
        const thumbName = frameThumbName(thumbRel, i);
        copyFiles.push({ name: thumbName, linkFrom: path.join(exploreDir, thumbRel) });
        thumbs.push(thumbName);
        report.files += 1;
      } else {
        thumbs.push(null);
      }
    }
    report.copied += 1;
    report.bytes += bytes;
    report.samples.frames += files.length;

    const firstFile = path.join(exploreDir, mids[0]);
    let width = null;
    let height = null;
    if (sharp) {
      try { const meta = await sharp(firstFile).metadata(); width = meta.width || null; height = meta.height || null; } catch {}
    }
    const createdAt = job.enqueueTime ? localIso(new Date(Number(job.enqueueTime))) : localIso(now);
    const warnings = Array.isArray(tags.warnings) && tags.warnings.length ? ' · ⚠ ' + tags.warnings.join('/') : '';
    const desc = [
      job.aspect ? '宽高比 ' + job.aspect : '',
      job.version ? 'MJ v' + job.version : '',
      job.batch ? '批次 ' + job.batch : '',
      warnings
    ].filter(Boolean).join(' · ');

    if (dryRun) { report.samples.imported += 1; return; }
    const id = nextAssetId(libraryDir, maxAssetNumber(db));
    const origin = { system: 'mj-explore', id: job.id, path: itemRelDir(id), files, thumbs, missing: false };
    const title = titleOf(job.prompt || job.title);
    const tags2 = tagList(tags.styles, tags.subjects, tags.topics, job.version ? ['MJ v' + job.version] : []);
    const meta = {
      id, title, type: 'image', collection: SAMPLE_COLLECTION, tags: tags2, ext: 'WEBP',
      width, height, shotAt: createdAt, author: job.author || '', status: 'ready',
      source: SAMPLE_SOURCE_URL, credit: (job.author ? job.author + ' · ' : '') + 'Midjourney Explore',
      license, frames: files.map((_, i) => i), origin, importBatch: batchId,
      createdAt, updatedAt: createdAt
    };
    // 一素材一目录：成图帧、来源缩略图、提示词都进这条素材自己的目录
    createItem(libraryDir, id, {
      meta,
      texts: { prompt: job.prompt || '', desc },
      files: copyFiles
    });
    pending.push({
      id,
      title,
      type: 'image',
      collection: SAMPLE_COLLECTION,
      tags: tags2,
      ext: 'WEBP',
      dims: width && height ? width + ' × ' + height : job.aspect || '—',
      width, height,
      bytes,
      createdAt,
      updatedAt: createdAt,
      lastUsed: null,
      shotAt: createdAt,
      author: job.author || '',
      uses: 0,
      favorite: false,
      status: 'ready',
      version: 'v1',
      pages: null,
      duration: null,
      desc,
      source: SAMPLE_SOURCE_URL,
      prompt: job.prompt || null,
      credit: meta.credit,
      license,
      art: null,
      frames: meta.frames,
      src: null,
      colour: null,
      thumb: 'ready',
      origin,
      importBatch: batchId,
      dirty: [],
      deletedAt: null,
      schemaVersion: 1
    });
    report.samples.imported += 1;
    if (pending.length >= 200) flush();
  }

  async function addMaterial(item) {
    const images = (item.images || []).filter((img) => img && img.file && fs.existsSync(path.join(materialsDir, img.file)));
    if (!images.length) { report.materials.skippedNoImage += 1; return; }
    const files = [];
    const copyFiles = [];
    let bytes = 0;
    for (let i = 0; i < images.length; i += 1) {
      const src = path.join(materialsDir, images[i].file);
      const name = frameName(images[i].file, i);
      bytes += fs.statSync(src).size;
      files.push(name);
      copyFiles.push({ name, linkFrom: src });
      report.files += 1;
    }
    report.copied += 1;
    report.bytes += bytes;
    report.materials.frames += files.length;

    let width = null;
    let height = null;
    if (sharp) {
      try {
        const meta = await sharp(path.join(materialsDir, images[0].file)).metadata();
        width = meta.width || null;
        height = meta.height || null;
      } catch {}
    }
    const prompt = images.map((img) => String(img.prompt || '').trim()).filter(Boolean).join('\n\n');
    const createdAt = item.createdAt ? localIso(new Date(item.createdAt)) : localIso(now);

    if (dryRun) { report.materials.imported += 1; return; }
    const id = nextAssetId(libraryDir, maxAssetNumber(db));
    const origin = { system: 'mj-materials', id: item.id, path: itemRelDir(id), files, thumbs: files.slice(), missing: false };
    const title = titleOf(item.prompt);
    const tags2 = tagList(item.tags, item.styles, item.subjects, item.topics);
    const updatedAt = item.updatedAt ? localIso(new Date(item.updatedAt)) : createdAt;
    const meta = {
      id, title, type: 'image', collection: MATERIAL_COLLECTION, tags: tags2, ext: 'WEBP',
      width, height, shotAt: createdAt, author: item.author || '', status: 'ready',
      source: item.source || '自有', credit: item.author || '自有', license: item.source ? '' : '自有',
      frames: files.map((_, i) => i), origin, importBatch: batchId, createdAt, updatedAt
    };
    createItem(libraryDir, id, {
      meta,
      texts: { prompt: prompt || '', desc: item.note || '' },
      files: copyFiles
    });
    pending.push({
      id,
      title,
      type: 'image',
      collection: MATERIAL_COLLECTION,
      tags: tags2,
      ext: 'WEBP',
      dims: width && height ? width + ' × ' + height : '—',
      width, height,
      bytes,
      createdAt,
      updatedAt,
      lastUsed: null,
      shotAt: createdAt,
      author: item.author || '',
      uses: 0,
      favorite: false,
      status: 'ready',
      version: 'v1',
      pages: null,
      duration: null,
      desc: item.note || '',
      source: item.source || '自有',
      prompt: prompt || null,
      credit: meta.credit,
      license: meta.license,
      art: null,
      frames: meta.frames,
      src: null,
      colour: null,
      thumb: 'ready',
      origin,
      importBatch: batchId,
      dirty: [],
      deletedAt: null,
      schemaVersion: 1
    });
    report.materials.imported += 1;
    if (pending.length >= 200) flush();
  }

  if (!dryRun) {
    ensureCollection(db, SAMPLE_COLLECTION);
    if (!samplesOnly) ensureCollection(db, MATERIAL_COLLECTION);
  }

  for (const job of jobs) {
    if (!job.id) continue;
    if (known.has(job.id)) { report.samples.skippedDup += 1; continue; }
    await addSample(job);
  }
  for (const item of materials) {
    if (known.has(item.id)) { report.materials.skippedDup += 1; continue; }
    await addMaterial(item);
  }

  flush();
  db.close();

  if (reportDir && !dryRun) {
    fs.mkdirSync(reportDir, { recursive: true });
    const file = path.join(reportDir, 'mj-import-' + localIso(now).slice(0, 10) + '.json');
    fs.writeFileSync(file, JSON.stringify(report, null, 2));
    report.reportFile = file;
  }
  return report;
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isMain) {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  if (!process.env.MJ_ROOT) {
    console.error('没有配置 MJ 仓库目录。用法：\n  MJ_ROOT=<MJ Prompt Generator 目录> node tools/import-mj.mjs [--dry-run]');
    process.exit(1);
  }
  const result = await importMj({
    mjRoot: process.env.MJ_ROOT,
    libraryDir: process.env.LIB_DIR || path.join(root, 'library'),
    dryRun: process.argv.includes('--dry-run'),
    reportDir: path.join(root, 'reports')
  });
  console.log(JSON.stringify(result, null, 2));
  console.log('样本：新增 ' + result.samples.imported + '，跳过重复 ' + result.samples.skippedDup +
    '，无图 ' + result.samples.skippedNoImage + '，帧 ' + result.samples.frames);
  console.log('自建：新增 ' + result.materials.imported + '，跳过重复 ' + result.materials.skippedDup +
    '，无图 ' + result.materials.skippedNoImage + '，帧 ' + result.materials.frames);
  console.log('复制文件 ' + result.files + ' 个 / ' + (result.bytes / 1048576).toFixed(1) + ' MB（' + result.copied + ' 条素材）');
  if (result.reportFile) console.log('对账清单：' + result.reportFile);
}
