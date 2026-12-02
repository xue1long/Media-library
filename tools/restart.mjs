#!/usr/bin/env node
// run.bat 的「重启」实现：找到本仓库已经在跑的 Atlas 实例（可能不止一个端口），结束它，把端口腾出来。
// 真正的启动仍由 run.bat 前台执行——和过去一样，窗口留着、日志看得见、Ctrl+C 能停。
//
//   node tools/restart.mjs http://127.0.0.1:7788
//   node tools/restart.mjs http://127.0.0.1:7788 --dry-run   只说要杀谁，不动手
//
// 退出码（run.bat 按它决定下一步）：
//   0 = 没有旧实例（或已经杀干净），端口空着，可以起服务
//   1 = 端口被别的程序占着（不是 Atlas），什么都没杀
//   2 = 有旧实例但没杀掉，端口还占着
//
// 认身份靠服务自己写的 pidfile（library/.server-<port>.pid），不靠命令行：
// run.bat 和历史启动方式都是 `node server/index.mjs`（相对路径），命令行里根本没有仓库路径，
// 按命令行匹配既抓不到自己，也分不清是不是另一份 clone。
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const LIB = process.env.LIB_DIR || path.join(ROOT, 'library');
const TARGET = (process.argv[2] || 'http://127.0.0.1:7788').replace(/\/$/, '');
const DRY_RUN = process.argv.includes('--dry-run');
const PORT = Number(new URL(TARGET).port || 80);
const WAIT_MS = 10_000;

/** netstat -ano 的输出里找「谁在这个端口上 LISTEN」（IPv4 / IPv6 两行都算）。 */
export function parseNetstat(text, port) {
  for (const line of String(text || '').split(/\r?\n/)) {
    const cols = line.trim().split(/\s+/);
    if (cols.length < 5 || cols[3] !== 'LISTENING') continue;
    if (!cols[1].endsWith(':' + port)) continue;
    const pid = Number(cols[4]);
    if (pid) return pid;
  }
  return 0;
}

/** 这条命令行还像不像一个 Atlas 服务——只用来防「pid 被系统复用了」时误杀别人的进程。 */
export function isAtlasCmdline(text) {
  return /server[\\/]index\.mjs/.test(String(text || ''));
}

/** 这个端口上回答 Atlas 探针的是不是我们（别的程序占着 7788 时不能杀）。 */
function atlasUp(url) {
  return new Promise((resolve) => {
    const req = http.get(url + '/api/bootstrap', { timeout: 1500 }, (res) => {
      let body = '';
      res.on('data', (chunk) => { body += chunk; });
      res.on('end', () => resolve(res.statusCode === 200 && body.includes('schemaVersion')));
    });
    req.on('timeout', () => req.destroy());
    req.on('error', () => resolve(false));
  });
}

function cmdlineOf(pid) {
  try {
    if (process.platform === 'win32') {
      // 本机没有 wmic 了（Win11 移除），只能问 PowerShell。
      return execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
        '(Get-CimInstance Win32_Process -Filter "ProcessId=' + pid + '").CommandLine'],
      { encoding: 'utf8' }).trim();
    }
    return execFileSync('ps', ['-p', String(pid), '-o', 'command='], { encoding: 'utf8' }).trim();
  } catch {
    return '';
  }
}

function pidOnPort(port) {
  try {
    if (process.platform === 'win32') return parseNetstat(execFileSync('netstat', ['-ano'], { encoding: 'utf8' }), port);
    return Number(execFileSync('lsof', ['-ti', 'tcp:' + port], { encoding: 'utf8' }).split(/\s+/)[0]) || 0;
  } catch {
    return 0;
  }
}

function alive(pid) {
  try { process.kill(pid, 0); return true; } catch { return false; }
}

function kill(pid) {
  try {
    if (process.platform === 'win32') execFileSync('taskkill', ['/PID', String(pid), '/F'], { stdio: 'ignore' });
    else process.kill(pid, 'SIGTERM');
    return true;
  } catch {
    return false;
  }
}

/** 本仓库所有活着的实例：只看 library/ 下自己写的 pidfile，过期或 pid 被复用的顺手删掉。 */
function knownInstances() {
  if (!fs.existsSync(LIB)) return [];
  const found = [];
  for (const name of fs.readdirSync(LIB)) {
    if (!/^\.server-\d+\.pid$/.test(name)) continue;
    const file = path.join(LIB, name);
    let info = null;
    try { info = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* 坏文件下面会删 */ }
    const pid = Number(info && info.pid) || 0;
    if (pid && alive(pid) && isAtlasCmdline(cmdlineOf(pid))) {
      found.push({ pid, port: Number(info.port) || 0, file });
    } else {
      fs.rmSync(file, { force: true });
    }
  }
  return found;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** 主流程：只有直接运行本文件时才跑（被测试 import 时不能顺手把服务杀了）。 */
async function main() {
  const victims = knownInstances();
  const up = await atlasUp(TARGET);
  const holder = pidOnPort(PORT);
  const knownHolder = holder && victims.some((v) => v.pid === holder);

  if (up && holder && !knownHolder) {
    // 探针确认这个端口上是 Atlas，但它没留 pidfile（老版本起的）：按端口认领。
    victims.push({ pid: holder, port: PORT, file: null });
  }
  // 端口被占、探针说不是 Atlas、pidfile 里也没有它：绝不能杀，也不能起服务。
  if (!up && holder && !knownHolder) {
    console.log('[restart] 端口 ' + PORT + ' 被别的程序占着（PID ' + holder + '，不是 Atlas），没有动它。');
    process.exit(1);
  }

  if (!victims.length) {
    console.log('[restart] 没有在跑的实例，直接启动。');
    process.exit(0);
  }

  for (const v of victims) {
    const label = 'PID ' + v.pid + (v.port ? '（端口 ' + v.port + '）' : '');
    if (DRY_RUN) { console.log('[restart] 会结束 ' + label); continue; }
    console.log('[restart] 结束旧实例 ' + label + (kill(v.pid) ? '' : ' —— 杀不掉'));
    if (v.file) fs.rmSync(v.file, { force: true });
  }

  if (DRY_RUN) process.exit(0);

  // 等到端口真的空出来：taskkill 返回不代表监听已经释放，立刻起服务会撞 EADDRINUSE。
  const deadline = Date.now() + WAIT_MS;
  while (Date.now() < deadline) {
    const stillThere = victims.some((v) => alive(v.pid));
    if (!stillThere && !(await atlasUp(TARGET))) break;
    await sleep(200);
  }
  if ((await atlasUp(TARGET)) || victims.some((v) => alive(v.pid))) {
    console.log('[restart] ' + (WAIT_MS / 1000) + ' 秒内没停下来（端口还被占着）。');
    process.exit(2);
  }
  console.log('[restart] 旧实例已结束，端口 ' + PORT + ' 空出来了。');
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isMain) await main();
