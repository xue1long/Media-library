// 首次启动的样本素材：把原型里的种子数据（js/data.js + js/imported-prompts.js）
// 灌进库里，让没有导入 Eagle 库之前界面也有东西可看。运行期不再读这两个文件。
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { insertAsset, rowExists, counts, metaGet, metaSet, transaction } from './db.mjs';

function loadSeedAssets(root) {
  const sandbox = {
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    console
  };
  sandbox.window = sandbox;
  for (const file of ['js/imported-prompts.js', 'js/data.js']) {
    const code = fs.readFileSync(path.join(root, file), 'utf8');
    vm.runInNewContext(code, sandbox, { filename: file, timeout: 5000 });
  }
  const data = sandbox.AtlasData;
  return Array.isArray(data && data.ASSETS) ? data.ASSETS : [];
}

export function seedFromPrototype(db, root) {
  if (metaGet(db, 'seededAt') || counts(db).total > 0) return { seeded: 0, skipped: true };
  const assets = loadSeedAssets(root);
  let seeded = 0;
  transaction(db, () => {
    for (const a of assets) {
      if (!a || !a.id || rowExists(db, a.id)) continue;
      insertAsset(db, {
        id: a.id,
        title: a.title || '(未命名)',
        type: a.type || 'image',
        collection: a.collection || '',
        tags: Array.isArray(a.tags) ? a.tags : [],
        ext: a.ext || '',
        dims: a.dims || '—',
        bytes: Number(a.bytes) || 0,
        createdAt: a.createdAt || '',
        updatedAt: a.updatedAt || a.createdAt || '',
        lastUsed: a.lastUsed || null,
        author: a.author || '',
        uses: Number(a.uses) || 0,
        favorite: !!a.favorite,
        status: a.status || 'ready',
        version: a.version || 'v1',
        pages: a.pages ?? null,
        duration: a.duration || null,
        desc: a.desc || '',
        source: a.source || '来源不明',
        art: typeof a.art === 'number' ? a.art : null,
        frames: Array.isArray(a.frames) ? a.frames : [],
        src: a.src || null,
        colour: null,
        thumb: a.src ? 'ready' : 'none',
        origin: { system: 'seed', id: a.id },
        importBatch: 'seed',
        dirty: [],
        deletedAt: null,
        schemaVersion: 1
      });
      seeded += 1;
    }
    metaSet(db, 'seededAt', new Date().toISOString());
  });
  return { seeded, skipped: false };
}
