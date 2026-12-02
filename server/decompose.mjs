// 提示词拆解：把一条 Midjourney 提示词按七段式拆开。
// 独立于正文整理：框架（七段定义、信号词、铁律）由 kind=decompose 的技能提供，
// 这里只固定**输出契约**与调用方式——基础整理规则（压到 40%、去口播噪音）不参与。
import { callChat } from './tidy.mjs';

/** 单条提示词的上限：拆解只处理一条 MJ 提示词，超了是喂错了东西。 */
export const PROMPT_LIMIT = 12000;

export const DECOMPOSE_CONTRACT = [
  '输出契约（必须遵守）：',
  '1. 输出 Markdown，固定这七个小节、按顺序，缺的段也要出现并写「（无）」，不猜、不补段、不合并：',
  '   ## ① 主体',
  '   ## ② 动作与状态',
  '   ## ③ 细节与环境',
  '   ## ④ 构图与镜头',
  '   ## ⑤ 光线与色彩',
  '   ## ⑥ 风格与审美',
  '   ## ⑦ 参数尾',
  '2. 每段只写原文里支撑这一段的词，保留英文原词、后面用括号补中文；不改写、不润色成通顺句子。',
  '3. 七段之后固定三行：',
  '   - **框架判定**：人物画像 / 物体描述 / 判不出，主观判断标「（推断）」',
  '   - **体检**：✅ 合规项；⚠️ 风险项（每条写具体理由，没有就写「无」）',
  '   - **中文速读**：一句话说这条提示词在画什么、什么调性',
  '4. 只解构这一条已有提示词，不生成新提示词；原文里的错字、失效参数照实指出，不替它改。',
  '5. 主观项（像哪套框架、命中哪条构图法）必须标「推断」，不写成事实。'
].join('\n');

/** 框架（技能正文）在前，输出契约在后：技能说「怎么拆」，契约说「交什么」。 */
export function buildDecomposeSystem(skill) {
  const rules = String((skill && skill.rules) || '').trim();
  if (!rules) throw new Error('拆解技能缺少框架正文');
  return rules + '\n\n' + DECOMPOSE_CONTRACT;
}

/** 拆一条提示词。提示词是短文本，一次调用、不切块；system 由调用方用 buildDecomposeSystem 拼好。 */
export async function decomposePrompt(prompt, provider, system) {
  const text = String(prompt || '').trim();
  if (!text) throw new Error('提示词是空的');
  if (text.length > PROMPT_LIMIT) {
    throw new Error('提示词超过 ' + PROMPT_LIMIT + ' 字，拆解只处理单条提示词');
  }
  const sys = String(system || '');
  if (!sys) throw new Error('缺少拆解系统提示词');
  const out = await callChat(provider, [
    { role: 'system', content: sys },
    { role: 'user', content: text }
  ]);
  return { decomposed: out };
}
