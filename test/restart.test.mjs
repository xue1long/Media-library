// run.bat 重启链路的验收：怎么从 netstat 里认端口、怎么判断一条命令行还算不算 Atlas、
// 服务有没有留下/清掉自己的 pidfile（tools/restart.mjs 靠它认实例）。
// 真的杀进程没法在测试进程里做（会把自己杀了），那一半靠手动跑 tools/restart.mjs 验证。
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseNetstat, isAtlasCmdline } from '../tools/restart.mjs';
import { startServer } from '../server/index.mjs';

let tmp;

before(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-restart-'));
});

after(() => {
  if (tmp) { try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); } catch {} }
});

// 真实的 netstat -ano 长这样（IPv4 和 IPv6 各一行，同一进程）。
const NETSTAT = [
  '',
  '活动连接',
  '',
  '  协议  本地地址          外部地址        状态           PID',
  '  TCP    127.0.0.1:7788         0.0.0.0:0              LISTENING       25288',
  '  TCP    [::1]:7788             [::]:0                 LISTENING       25288',
  '  TCP    127.0.0.1:7791         0.0.0.0:0              LISTENING       15140',
  '  TCP    127.0.0.1:7788         127.0.0.1:52344        ESTABLISHED     25288',
  '  TCP    127.0.0.1:80           0.0.0.0:0              LISTENING       4',
  ''
].join('\r\n');

test('netstat 解析：只认 LISTENING 的本地端口，IPv4/IPv6 都算', () => {
  assert.equal(parseNetstat(NETSTAT, 7788), 25288);
  assert.equal(parseNetstat(NETSTAT, 7791), 15140);
  assert.equal(parseNetstat(NETSTAT, 80), 4);
  // 别的端口、ESTABLISHED 行、空输出都不能被误认
  assert.equal(parseNetstat(NETSTAT, 9999), 0);
  assert.equal(parseNetstat(NETSTAT, 52344), 0);
  assert.equal(parseNetstat('', 7788), 0);
});

test('命令行判定：能认出本仓库的服务，不把 node 的别的脚本当 Atlas', () => {
  assert.equal(isAtlasCmdline('"C:\\Program Files\\nodejs\\node.exe" server/index.mjs'), true);
  assert.equal(isAtlasCmdline('node server\\index.mjs'), true);
  assert.equal(isAtlasCmdline('node E:\\002-素材收集\\imge\\server\\index.mjs'), true);
  assert.equal(isAtlasCmdline('node tools/watch-once.mjs --all'), false);
  assert.equal(isAtlasCmdline('node server/index.html-notes.mjs'), false);
  assert.equal(isAtlasCmdline(''), false);
});

test('服务启动时留下 pidfile，正常关闭时清掉', async () => {
  const dir = path.join(tmp, 'library');
  fs.mkdirSync(dir, { recursive: true });
  const app = await startServer({ port: 0, libraryDir: dir, eagleDir: dir, seed: false, watch: false });
  const file = path.join(dir, '.server-' + app.port + '.pid');
  assert.ok(fs.existsSync(file), '启动后要有 pidfile，否则重启时认不出实例');
  const info = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(info.pid, process.pid);
  assert.equal(info.port, app.port);
  assert.equal(info.url, 'http://127.0.0.1:' + app.port);

  await app.close();
  assert.equal(fs.existsSync(file), false, '关闭后要清掉，不然下次会去杀一个已经不存在的 pid');
});
