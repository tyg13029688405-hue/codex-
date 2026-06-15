import fs from "node:fs";
import path from "node:path";
import { QualityCheckResult } from "../types";

const sensitivePatterns = [
  /sk-[A-Za-z0-9_-]{16,}/,
  /api[_-]?key\s*[:=]\s*['"]?[A-Za-z0-9_-]{12,}/i,
  /password\s*[:=]\s*['"]?[^'"\s]{8,}/i,
  /\/Users\/[^/\s]+\/[^\s]+/
];

const internalTermPatterns = [
  /\b[a-z]+_[a-z]+(?:\.[a-z0-9_]+)+\b/,
  /\b[a-z]+(?:_[a-z0-9]+){2,}\b/,
  /reusability_score/i,
  /workflow pattern/i,
  /unknown\.other/i,
  /taxonomy/i,
  /classification/i,
  /unclassified_repeated_pattern/i
];

const halfEnglishFallbackPatterns = [
  /\b[a-z]+(?:\s+[a-z]+)+相关材料\b/i,
  /\b[a-z]+(?:_[a-z0-9]+)+相关材料\b/i
];

function sectionBlock(markdown: string, label: string): string {
  const start = markdown.indexOf(label);
  if (start === -1) return "";
  const rest = markdown.slice(start + label.length);
  const nextHeading = rest.search(/\n##\s+/);
  return nextHeading === -1 ? rest : rest.slice(0, nextHeading);
}

export function checkSkillMarkdown(markdown: string): QualityCheckResult {
  const title = markdown.match(/^#\s+(.+)$/m)?.[1]?.trim() ?? "";
  const descriptionBlock = sectionBlock(markdown, "## Description");
  const newPurposeBlock = sectionBlock(markdown, "## Purpose");
  const oldOutputBlock = sectionBlock(markdown, "输出格式：");
  const newOutputBlock = sectionBlock(markdown, "## Output Format");
  const outputSections = (oldOutputBlock || newOutputBlock)
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => /^[-*]\s+\S+/.test(line));
  const triggerMatch = markdown.match(/触发词包括：(.+?)(?:。|\n)/);
  const triggerText = triggerMatch?.[1]?.trim() ?? "";
  const triggerCount = triggerText
    .split(/[、,，]/)
    .map((item) => item.trim())
    .filter((item) => item && item !== "建议触发词" && item !== "建议核对")
    .length;
  const lowConfidenceTriggerMarked = /建议触发词|建议人工核对|建议核对/.test(markdown);
  const genericDescription = /当用户需要处理「[^」]+」这类高频、结构稳定的任务时使用。/.test(descriptionBlock);
  const hasOldStructure = /^##\s+Description/m.test(markdown) && /^##\s+Instructions/m.test(markdown);
  const hasNewStructure = /^##\s+Purpose/m.test(markdown) && /^##\s+When to Use/m.test(markdown) && /^##\s+Required Inputs/m.test(markdown) && /^##\s+Process/m.test(markdown) && /^##\s+Output Format/m.test(markdown);
  const triggerListCount = sectionBlock(markdown, "## When to Use")
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => /^[-*]\s+\S+/.test(line))
    .length;
  const required = [
    { key: "title", passed: Boolean(title), message: "必须包含 # 名称。" },
    { key: "specific_title", passed: title !== "重复任务工作流", message: "标题不能是“重复任务工作流”，需要改成用户可理解的具体用途。" },
    { key: "description", passed: hasOldStructure || hasNewStructure, message: "必须包含 Description/Instructions 或六段式 Purpose 结构。" },
    { key: "instructions", passed: hasOldStructure || hasNewStructure, message: "必须包含 Instructions 或六段式 Required Inputs/Process 结构。" },
    { key: "examples", passed: /^##\s+Examples/m.test(markdown), message: "必须包含 ## Examples。" },
    { key: "description_specific", passed: !genericDescription && Boolean(descriptionBlock.trim() || newPurposeBlock.trim()), message: "Description/Purpose 需要写清楚自然触发场景。" },
    {
      key: "triggers",
      passed: /触发词|Trigger|trigger|When to Use/i.test(markdown),
      message: "Description 中必须包含清晰触发词。"
    },
    {
      key: "trigger_count",
      passed: triggerCount >= 3 || triggerListCount >= 1 || lowConfidenceTriggerMarked,
      message: "触发词至少 3 个，或明确标注低置信/建议核对。"
    },
    {
      key: "output_format",
      passed: /输出格式|Output Format/.test(markdown),
      message: "必须包含输出格式。"
    },
    {
      key: "output_sections",
      passed: outputSections.length >= 3,
      message: "输出格式至少需要 3 个具体章节。"
    },
    {
      key: "privacy",
      passed: !sensitivePatterns.some((pattern) => pattern.test(markdown)),
      message: "草稿疑似包含敏感信息，需要脱敏。"
    },
    {
      key: "internal_terms",
      passed: !internalTermPatterns.some((pattern) => pattern.test(markdown)),
      message: "草稿包含内部标签或系统术语，需要改成用户可理解的表达。"
    },
    {
      key: "half_english_fallback",
      passed: !halfEnglishFallbackPatterns.some((pattern) => pattern.test(markdown)),
      message: "草稿包含半英文兜底输入，需要改成自然语言。"
    }
  ];

  const suggestions: string[] = [];
  if (!/^---\n[\s\S]*?\n---/m.test(markdown)) suggestions.push("建议补充 skill 元数据头部，便于 Codex 在技能列表中展示。");
  if (!/不适用|Do not|不应触发/.test(markdown)) suggestions.push("建议补充不应触发的情况，避免 skill 范围过宽。");
  if (!/输出格式/.test(markdown)) suggestions.push("建议明确输出格式和质量标准。");
  if ((markdown.match(/AI 推测，建议核对/g) ?? []).length > 2) suggestions.push("AI 推测内容较多，后续可用历史片段增强替换 Examples。");

  return {
    passed: required.every((item) => item.passed),
    required,
    suggestions
  };
}

export function checkDraftPath(draftPath: string): QualityCheckResult {
  const skillPath = path.join(draftPath, "SKILL.md");
  if (!fs.existsSync(skillPath)) {
    return {
      passed: false,
      required: [
        { key: "file", passed: false, message: "草稿目录中缺少 SKILL.md。" }
      ],
      suggestions: []
    };
  }
  return checkSkillMarkdown(fs.readFileSync(skillPath, "utf8"));
}
