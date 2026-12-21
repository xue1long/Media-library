// 结构文本渲染：拆解版 / 整理版那两份 Markdown 契约用到的小节、要点、粗体。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const sandbox = { window: {} };
vm.createContext(sandbox);
vm.runInContext(fs.readFileSync(new URL('../js/md.js', import.meta.url), 'utf8'), sandbox);
const MD = sandbox.window.AtlasMd;

test('七段式小节变成标题', () => {
  assert.equal(MD.toHTML('## ① 主体\na cat'), '<h3>① 主体</h3><p>a cat</p>');
  // 行内出现的 # 不是标题
  assert.equal(MD.toHTML('C# 语言'), '<p>C# 语言</p>');
});

test('要点与粗体', () => {
  assert.equal(
    MD.toHTML('## ① 主体\n- **框架判定**：人物画像 / 物体描述\n- ✅ 合规项'),
    '<h3>① 主体</h3><ul><li><strong>框架判定</strong>：人物画像 / 物体描述</li><li>✅ 合规项</li></ul>'
  );
});

test('空行分段，单行不丢换行', () => {
  assert.equal(MD.toHTML('第一段\n还是第一段\n\n第二段'), '<p>第一段<br>还是第一段</p><p>第二段</p>');
});

test('文本里的标签按字面显示', () => {
  assert.equal(MD.toHTML('<img src=x onerror=alert(1)>'), '<p>&lt;img src=x onerror=alert(1)&gt;</p>');
});

test('空文本不产出空标签', () => {
  assert.equal(MD.toHTML(''), '');
  assert.equal(MD.toHTML(null), '');
});
