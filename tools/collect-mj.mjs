// 一条命令跑完「采集 → 打标 → 导入」。
// 失败分级：采集失败中止（没有新快照，后面无意义）；打标失败只警告（LLM 挂了不该连图都进不了）；
// 导入失败中止（库与源不一致时不能假装成功）。来源与取舍见 docs/adr/0009。
//
//   npm run collect:mj                 采集 + 打标 + 导入
//   npm run collect:mj -- --skip-tag   没有配 LLM 时跳过打标
//   npm run collect:mj -- --pages 1    只抓 1 页（冒烟）
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const workspace = path.resolve(process.env.MJ_WORKSPACE || path.join(root, 'library', 'mj-workspace'));
const skipTag = args.includes('--skip-tag');
const skipImages = args.includes('--skip-images');

function valueOf(name) {
  const i = args.indexOf('--' + name);
  return i >= 0 ? args[i + 1] : null;
}

function step(label, scriptArgs, { fatal, env = {} }) {
  console.log('\n=== ' + label + ' ===');
  const result = spawnSync(process.execPath, scriptArgs, {
    stdio: 'inherit',
    cwd: root,
    env: { ...process.env, ...env }
  });
  if (result.status === 0) return true;
  console.log('[collect:mj] ' + label + '失败（退出码 ' + (result.status ?? result.signal) + '）');
  if (fatal) process.exit(result.status || 1);
  return false;
}

fs.mkdirSync(path.join(workspace, 'config'), { recursive: true });
console.log('[collect:mj] 工作区：' + workspace);

const collectArgs = [path.join(root, 'tools', 'mj', 'collect-explore.ts'), '--root', workspace];
for (const name of ['pages', 'window']) {
  const value = valueOf(name);
  if (value) collectArgs.push('--' + name, value);
}
if (skipImages) collectArgs.push('--skip-images');

step('采集', collectArgs, { fatal: true });

if (skipTag) {
  console.log('\n[collect:mj] 按参数跳过打标（--skip-tag）');
} else {
  step('打标', [path.join(root, 'tools', 'mj', 'tag-explore.mjs'), '--root', workspace], { fatal: false });
}

step('导入', [path.join(root, 'tools', 'import-mj.mjs')], { fatal: true, env: { MJ_ROOT: workspace } });
console.log('\n[collect:mj] 完成。工作区快照：' + path.join(workspace, 'config', 'explore.yaml'));
