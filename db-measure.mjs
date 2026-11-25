import { DatabaseSync } from 'node:sqlite';
const db = new DatabaseSync('E:\\002-Pr\\ai-image-gallery\\gallery.db', { readOnly: true });
const r = db.prepare("SELECT COUNT(*) n, SUM(LENGTH(COALESCE(prompt,''))) total, AVG(LENGTH(COALESCE(prompt,''))) avg, MAX(LENGTH(COALESCE(prompt,''))) max FROM item WHERE collection='prompts' AND deleted_at IS NULL").get();
console.log('prompt chars: n=' + r.n + ' total=' + r.total + ' avg=' + Math.round(r.avg) + ' max=' + r.max + ' (' + (r.total/1048576).toFixed(1) + ' MB utf8-ish)');
const t = db.prepare("SELECT COUNT(*) n, SUM(LENGTH(title)) total FROM item WHERE collection='prompts'").get();
console.log('titles total: ' + t.total);
db.close();
