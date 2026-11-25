import { DatabaseSync } from 'node:sqlite';
const db = new DatabaseSync('E:\\002-素材收集\\imge\\library\\atlas.sqlite', { readOnly: true });
console.log('total:', db.prepare('SELECT COUNT(*) c FROM assets').get().c);
console.log('gallery:', db.prepare("SELECT COUNT(*) c FROM assets WHERE origin LIKE '%\"gallery\"%'").get().c);
console.log('by collection:', JSON.stringify(db.prepare('SELECT collection, COUNT(*) n FROM assets GROUP BY collection ORDER BY n DESC').all()));
const one = db.prepare("SELECT * FROM assets WHERE origin LIKE '%\"gallery\"%' AND json_array_length(frames) > 1 LIMIT 1").get();
console.log('multi-frame sample:', JSON.stringify({ id: one.id, title: one.title, tags: JSON.parse(one.tags), frames: JSON.parse(one.frames), origin: JSON.parse(one.origin), credit: one.credit, license: one.license }));
db.close();
