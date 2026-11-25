import { DatabaseSync } from 'node:sqlite';
const ours = new DatabaseSync('E:\\002-素材收集\\imge\\library\\atlas.sqlite', { readOnly: true });
const gal = new DatabaseSync('E:\\002-Pr\\ai-image-gallery\\gallery.db', { readOnly: true });
const seeds = ours.prepare("SELECT id, title, source, src FROM assets WHERE src IS NOT NULL AND src <> ''").all();
console.log('seeds with src:', seeds.length);
const bySource = new Map(gal.prepare("SELECT source_url, ext_id FROM item WHERE collection='prompts'").all().map(r => [r.source_url, r.ext_id]));
const extIds = new Set(gal.prepare("SELECT ext_id FROM item WHERE collection='prompts'").all().map(r => r.ext_id));
let srcHits = 0, extHits = 0;
for (const s of seeds) {
  if (bySource.has(s.source)) srcHits += 1;
  const m = /prompt-(\d+)/.exec(s.src || '');
  if (m && extIds.has('gpt2-' + m[1])) extHits += 1;
}
console.log('seed source_url matches gallery:', srcHits);
console.log('seed src digits match gallery ext_id:', extHits);
console.log('sample seed:', JSON.stringify(seeds[0]));
ours.close(); gal.close();
