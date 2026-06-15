import { TaskSample } from "../types";

export const skillSenseNoisePatterns = [
  "SkillSense",
  "skillsense",
  "build-skill",
  "build-skill-confirm",
  "capture-last",
  "capture-confirm",
  "observe-current",
  "builder_id",
  "draft_id",
  "确认生成草稿",
  "生成第一个草稿",
  "查看模板",
  "六段模板",
  "确认这个工作流",
  "把刚才的流程沉淀成skill",
  "把刚才的流程沉淀成 skill",
  "沉淀为skill",
  "沉淀为 skill",
  "用六段模板记录这个工作流"
];

const lowInfoFollowupPattern = /^(继续|好的|改一下|按刚才的|再来|再来一段|下一段|这个也处理一下|继续处理|照这个格式|continue|same format|as above)\s*[。.!！?？]*$/i;
const taskVerbPattern = /生成|分析|审查|翻译|整理|写|修复|总结|评估|优化|改写|校阅|打分|重构|排查|设计|规划/;

function chineseCount(text: string): number {
  return text.match(/[\u4e00-\u9fa5]/g)?.length ?? 0;
}

function englishWordCount(text: string): number {
  return text.match(/[A-Za-z]+(?:'[A-Za-z]+)?/g)?.length ?? 0;
}

export function isSkillSenseNoiseText(text: string): boolean {
  return skillSenseNoisePatterns.some((pattern) => text.includes(pattern));
}

export function isSkillSenseNoiseSample(sample: TaskSample): boolean {
  return isSkillSenseNoiseText(sample.raw_prompt ?? "");
}

export function isLowInfoFollowupText(text: string): boolean {
  return lowInfoFollowupPattern.test(text.trim());
}

export function isCompleteTaskText(text: string): boolean {
  const zh = chineseCount(text);
  return zh >= 20 || englishWordCount(text) >= 15 || (taskVerbPattern.test(text) && zh >= 10);
}

export function isCompleteTaskSample(sample: TaskSample): boolean {
  return isCompleteTaskText(sample.raw_prompt ?? "");
}
