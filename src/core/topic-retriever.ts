import { TaskSample } from "../types";
import { isSkillSenseNoiseSample, skillSenseNoisePatterns } from "./workflow-noise";

export interface TopicRetrievalResult {
  selectedTurns: TaskSample[];
  topicTerms: string[];
  confidence: "high" | "low";
  issues: string[];
}

const genericTopicTerms = new Set([
  "以上",
  "上面",
  "刚才",
  "部分",
  "流程",
  "任务",
  "内容",
  "相关",
  "修改",
  "优化",
  "生成",
  "处理",
  "分析",
  "总结",
  "沉淀",
  "保存",
  "skill",
  "prompt"
]);

export const topicNoisePatterns = skillSenseNoisePatterns;

function containsChinese(text: string): boolean {
  return /[\u4e00-\u9fa5]/.test(text);
}

function unique(values: string[]): string[] {
  return [...new Set(values.map((value) => value.trim()).filter(Boolean))];
}

function splitChineseTopic(topic: string): string[] {
  const terms = [topic.trim()];
  for (let len = 2; len <= Math.min(6, topic.length); len += 1) {
    for (let i = 0; i <= topic.length - len; i += 1) terms.push(topic.slice(i, i + len));
  }
  return unique(terms).filter((term) => term.length >= 2 && !genericTopicTerms.has(term));
}

function splitEnglishTopic(topic: string): string[] {
  return unique(topic.toLowerCase().split(/\s+/))
    .filter((term) => term.length >= 3 && !genericTopicTerms.has(term));
}

export function extractTopicTerms(topic: string): string[] {
  const cleaned = topic.trim();
  if (!cleaned) return [];
  return containsChinese(cleaned) ? splitChineseTopic(cleaned) : splitEnglishTopic(cleaned);
}

export function isTopicNoise(sample: TaskSample): boolean {
  return isSkillSenseNoiseSample(sample);
}

export function topicTurnText(sample: TaskSample): string {
  return [sample.raw_prompt, sample.raw_assistant_summary].filter(Boolean).join("\n");
}

export function scoreTurnByTopic(sample: TaskSample, topic: string, topicTerms: string[]): number {
  const text = topicTurnText(sample);
  if (!text.trim()) return 0;
  let score = 0;
  if (text.includes(topic)) score += 10;
  const lower = text.toLowerCase();
  for (const term of topicTerms) {
    const target = containsChinese(term) ? text : lower;
    const needle = containsChinese(term) ? term : term.toLowerCase();
    if (target.includes(needle)) score += term.length >= 3 ? 3 : 2;
  }
  if (score <= 0) return 0;
  score += 2;
  if ((sample.raw_prompt ?? "").trim().length < 10) score -= 2;
  return score;
}

function expandWithAdjacentTurns(topIndexes: number[], cleaned: TaskSample[]): TaskSample[] {
  const indexes = new Set<number>();
  for (const index of topIndexes) {
    indexes.add(index);
    indexes.add(Math.max(0, index - 1));
    indexes.add(Math.min(cleaned.length - 1, index + 1));
  }
  return [...indexes]
    .sort((a, b) => a - b)
    .map((index) => cleaned[index])
    .filter((sample) => !isTopicNoise(sample))
    .slice(0, 16);
}

export function selectTopicRelevantTurns(samples: TaskSample[], topic: string): TopicRetrievalResult {
  const topicTerms = extractTopicTerms(topic);
  const cleaned = samples.filter((sample) => !isTopicNoise(sample));
  const scored = cleaned
    .map((sample, index) => ({ sample, index, score: scoreTurnByTopic(sample, topic, topicTerms) }))
    .filter((item) => item.score > 0)
    .sort((a, b) => b.score - a.score);

  if (scored.length === 0) {
    return { selectedTurns: [], topicTerms, confidence: "low", issues: ["topic_low_match"] };
  }

  const selectedTurns = scored.length >= 2
    ? expandWithAdjacentTurns(scored.slice(0, 8).map((item) => item.index), cleaned)
    : scored.slice(0, 8).map((item) => item.sample);
  const confidence = selectedTurns.length >= 2 ? "high" : "low";
  return {
    selectedTurns,
    topicTerms,
    confidence,
    issues: confidence === "high" ? [] : ["topic_low_match"]
  };
}

export function filterInputsBySelectedTurns(inputs: string[], selectedTurns: TaskSample[]): string[] {
  if (selectedTurns.length < 2) return inputs;
  const selectedText = selectedTurns.map(topicTurnText).join("\n");
  return inputs.filter((input) => selectedText.includes(input));
}
