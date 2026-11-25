import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
const root = 'E:\\002-Pr\\ai-image-gallery';
const db = new DatabaseSync(path.join(root, 'gallery.db'), { readOnly: true });

console.log('prompt items:', db.prepare("SELECT COUNT(*) c FROM item WHERE collection='prompts' AND deleted_at IS NULL").get().c);
const it = db.prepare("SELECT * FROM item WHERE collection='prompts' LIMIT 1").get();
console.log('item sample:', JSON.stringify({ id: it.id, ext_id: it.ext_id, title: it.title, title_alt: it.title_alt, author: it.author, source_url: it.source_url, model: it.model, published_at: it.published_at, meta: it.meta }, null, 0));
console.log('prompt sample:', String(it.prompt).slice(0, 200));
console.log('prompt_raw sample:', String(it.prompt_raw).slice(0, 120));
const tags = db.prepare(`SELECT t.ns, t.name, t.name_zh FROM item_tag it JOIN tag t ON t.id=it.tag_id WHERE it.item_id=?`).all(it.id);
console.log('item tags:', JSON.stringify(tags));
const assets = db.prepare(`SELECT a.*, ia.role, ia.ordinal FROM item_asset ia JOIN asset a ON a.id=ia.asset_id WHERE ia.item_id=? ORDER BY ia.ordinal`).all(it.id);
console.log('item assets:', JSON.stringify(assets.map(a=>({p:a.path, role:a.role, ord:a.ordinal, w:a.width, h:a.height, mime:a.mime})), null, 0));
for (const a of assets) {
  const th = db.prepare("SELECT path FROM derivative WHERE asset_id=? AND kind='thumb'").get(a.id);
  console.log('asset', a.path, 'exists', fs.existsSync(path.join(root, a.path)), '| thumb', th && th.path, th && fs.existsSync(path.join(root, th.path)));
}
console.log('--- tag namespaces on prompts items ---');
for (const r of db.prepare(`SELECT t.ns, COUNT(DISTINCT it.item_id) items, COUNT(*) links FROM item_tag it JOIN tag t ON t.id=it.tag_id JOIN item i ON i.id=it.item_id WHERE i.collection='prompts' GROUP BY t.ns ORDER BY links DESC`).all()) console.log(r.ns, r.items, r.links);
console.log('--- 模型 tags ---');
console.log(JSON.stringify(db.prepare(`SELECT t.id,t.name,t.name_zh, COUNT(*) n FROM item_tag it JOIN tag t ON t.id=it.tag_id JOIN item i ON i.id=it.item_id WHERE i.collection='prompts' AND t.ns='模型' GROUP BY t.id`).all()));
console.log('--- images per item distribution ---');
console.log(JSON.stringify(db.prepare(`SELECT n, COUNT(*) c FROM (SELECT ia.item_id, COUNT(*) n FROM item_asset ia JOIN item i ON i.id=ia.item_id WHERE i.collection='prompts' GROUP BY ia.item_id) GROUP BY n ORDER BY n`).all()));
db.close();
