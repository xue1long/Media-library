// 库目录放在同步盘上时，三件防护：本机快照、冲突副本告警、跨机单写锁。
// 库里的 SQLite 是 3 万条素材的人工字段，丢了补不回来；OneDrive 同时被两台机器写会产出冲突副本，
// 而 WAL 在同步盘上等于「两个进程各写一半」，所以这里只做最小防护：发现不对劲就大声说，不静默继续。
import fs from 'node:fs';
import crypto from 'node:crypto';
import os from 'node:os';
import path from 'node:path';

const KEEP_SNAPSHOTS = 5;

/** 每天一份、保留 5 份的库快照，落在机器私有目录（不进同步盘）。VACUUM INTO 对运行中的 WAL 库是原子的。
 *  文件名带库路径指纹：测试用的临时库和真库不会互相占当天的名额。 */
export function snapshotLibrary(db, libraryDir, privateDir) {
  if (!privateDir) return null;
  const dir = path.join(privateDir, 'backups');
  fs.mkdirSync(dir, { recursive: true });
  const tag = crypto.createHash('sha1').update(path.resolve(libraryDir)).digest('hex').slice(0, 8);
  const stamp = new Date().toISOString().slice(0, 10);
  const prefix = 'atlas-' + tag + '-';
  const target = path.join(dir, prefix + stamp + '.sqlite');
  if (!fs.existsSync(target)) {
    try {
      db.exec("VACUUM INTO '" + target.replace(/'/g, "''") + "'");
    } catch (err) {
      console.error('[library] 快照失败：', err.message);
      return null;
    }
  }
  const snaps = fs.readdirSync(dir).filter((n) => n.startsWith(prefix) && /^atlas-[0-9a-f]{8}-\d{4}-\d{2}-\d{2}\.sqlite$/.test(n)).sort();
  for (const name of snaps.slice(0, Math.max(0, snaps.length - KEEP_SNAPSHOTS))) {
    fs.rmSync(path.join(dir, name), { force: true });
  }
  return target;
}

/** 同步盘撞车会留下 `atlas (1).sqlite`、`atlas-副本.sqlite` 这类文件：删之前得先让人看见。 */
export function warnConflictCopies(libraryDir) {
  let names = [];
  try { names = fs.readdirSync(libraryDir); } catch { return []; }
  const odd = names.filter((n) => /^atlas.*\.sqlite$/.test(n) && n !== 'atlas.sqlite');
  if (odd.length) {
    console.warn('[library] 发现冲突副本，库里可能有另一台机器的改动没合并：' + odd.join(', ') +
      '（先比较内容，确认后再删）');
  }
  return odd;
}

/**
 * 跨机单写锁：锁文件跟着库走，靠同步盘让对方看见。
 * 只告警不退出——同步有延迟，挡住正常启动比放过的代价大；真正防丢的是快照。
 */
export function warnOtherWriter(libraryDir) {
  const file = path.join(libraryDir, '.atlas-lock.json');
  const host = os.hostname();
  try {
    const prev = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (prev && prev.host && prev.host !== host) {
      const ageHours = (Date.now() - Date.parse(prev.at || 0)) / 3600000;
      if (ageHours < 24) {
        console.warn('[library] 这个库最近被另一台机器（' + prev.host + '，' + prev.at + '）打开过。' +
          '同一份库不要两台机器同时开服务，否则会互相覆盖。');
      }
    }
  } catch { /* 没有锁文件或读不动都不挡启动 */ }
  try {
    fs.writeFileSync(file, JSON.stringify({ host, pid: process.pid, at: new Date().toISOString() }));
  } catch { /* 同步盘暂时不可写也不挡启动 */ }
  return () => {
    try {
      const now = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (now && now.host === host && now.pid === process.pid) fs.rmSync(file, { force: true });
    } catch { /* 已经没了就算了 */ }
  };
}
