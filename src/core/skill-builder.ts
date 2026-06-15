import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { codexSamplesFromPaths } from "../adapters/codex";
import { TaskSample } from "../types";
import { loadConfig } from "./config";
import { Database, sqlQuote } from "./db";
import { ensureDir, writeJson } from "./fs";
import { paths } from "./paths";
import { checkSkillMarkdown } from "./quality-checker";
import { companionCommand } from "./companion-command";
import { titleForTaskType } from "./naming";
import { readableLabel, sectionsForOutputGoal, buildWorkflowPresentation } from "./workflow-presentation";
import { defaultSkillBuilderRefiner, SkillBuilderRefinement, SkillBuilderRefiner } from "./skill-builder-refiner";
import { CommonWorkflowPattern } from "./workflow-pattern";
import { filterInputsBySelectedTurns, selectTopicRelevantTurns } from "./topic-retriever";
import { isCompleteTaskSample, isLowInfoFollowupText, isSkillSenseNoiseSample } from "./workflow-noise";

export interface SkillBuilderExample {
  input: string;
  output: string;
}

export interface SkillBuilderTemplate {
  name: string;
  purpose: string;
  triggers: {
    use_when: string[];
    do_not_use_when: string[];
  };
  inputs: string[];
  process: string[];
  output: string[];
  examples: SkillBuilderExample[];
}

export type SkillBuilderStatus = "needs_confirmation" | "needs_more_info" | "drafted" | "cancelled";

export interface SkillBuilderSession {
  id: string;
  source: "last_task" | "manual" | "topic" | "recommendation";
  source_session_ref?: string;
  template: SkillBuilderTemplate;
  missing_fields: string[];
  status: SkillBuilderStatus;
  draft_id?: string;
  created_at: string;
  updated_at: string;
}

export interface SkillBuilderStartResult {
  status: "needs_confirmation" | "not_found";
  confidence?: "high" | "low";
  builder_id?: string;
  topic?: string;
  template?: SkillBuilderTemplate;
  refinement?: SkillBuilderRefinement;
  editable_fields?: Array<"name" | "purpose" | "triggers" | "inputs" | "process" | "output" | "examples">;
  issues?: string[];
  missing_fields?: string[];
  message: string;
  actions?: Array<{ label: string; command: string; description: string }>;
}

interface RecommendationBuilderRow {
  id: string;
  title: string;
  cluster_id: string;
  task_type: string;
  common_pattern_json: string | null;
  reusability_score: number | null;
}

export interface SkillBuilderConfirmResult {
  status: "draft_created" | "needs_confirmation" | "needs_review" | "needs_more_info" | "not_found";
  builder_id?: string;
  draft_id?: string;
  draft_path?: string;
  path?: string;
  used_overrides?: boolean;
  template?: SkillBuilderTemplate;
  missing_fields?: string[];
  errors?: string[];
  message: string;
  quality_check?: unknown;
}

export interface SkillBuilderConfirmOverrides {
  name?: string;
  purpose?: string;
  useWhen?: string[];
  doNotUseWhen?: string[];
  triggers?: string[];
  inputs?: string[];
  process?: string[];
  output?: string[];
  examples?: SkillBuilderExample[];
}

interface BuilderRow {
  id: string;
  source: string;
  source_session_ref: string | null;
  template_json: string;
  missing_fields_json: string;
  refinement_json: string | null;
  status: string;
  draft_id: string | null;
}

const genericPlaceholder = {
  name: "重复任务工作流",
  purpose: "将用户反复完成的任务整理为可复用工作流，减少重复说明成本。",
  triggers: {
    use_when: ["用户需要重复完成同类任务，并希望获得稳定输出时使用。"],
    do_not_use_when: ["任务目标不明确，或缺少必要输入材料时不使用。"]
  },
  inputs: ["原始任务材料", "期望处理目标", "输出格式要求"],
  process: [
    "识别用户的核心目标和输入材料",
    "整理稳定的处理步骤和判断标准",
    "按固定格式输出可复用结果"
  ],
  output: ["结构化结果", "关键判断", "后续建议"]
};

function isLowInfoFollowup(sample: TaskSample): boolean {
  return isLowInfoFollowupText(sample.raw_prompt ?? "");
}

function isSkillsenseNoise(sample: TaskSample): boolean {
  return isSkillSenseNoiseSample(sample);
}

export function normalizeTopic(topic: string): string {
  return topic
    .replace(/沉淀|保存|生成|做成|skill|SkillSense/g, "")
    .replace(/[，。,.]/g, "")
    .trim();
}

export function extractTopicFromRequest(text: string): string | null {
  const patterns = [
    /关于(.+?)的部分/,
    /关于(.+?)的流程/,
    /前面(.+?)相关/,
    /上面(.+?)这一类/,
    /刚才(.+?)这个流程/
  ];
  for (const pattern of patterns) {
    const match = text.match(pattern);
    if (match?.[1]) {
      const topic = normalizeTopic(match[1]);
      if (topic) return topic;
    }
  }
  return null;
}

function unique(values: string[]): string[] {
  return [...new Set(values.map((value) => value.trim()).filter(Boolean))];
}

function isCompleteTask(sample: TaskSample): boolean {
  return isCompleteTaskSample(sample);
}

function latestCompleteTask(): TaskSample | null {
  const config = loadConfig();
  const samples = codexSamplesFromPaths(config.agents.codex.session_paths)
    .filter((sample) => !isSkillsenseNoise(sample))
    .filter((sample) => !isLowInfoFollowup(sample))
    .filter((sample) => isCompleteTask(sample))
    .filter((sample) => Boolean(sample.raw_assistant_summary?.trim()))
    .sort((a, b) => new Date(b.occurred_at).getTime() - new Date(a.occurred_at).getTime());
  return samples[0] ?? null;
}

function allRecentCompleteTasks(): TaskSample[] {
  const config = loadConfig();
  return codexSamplesFromPaths(config.agents.codex.session_paths)
    .filter((sample) => !isSkillsenseNoise(sample))
    .filter((sample) => !isLowInfoFollowup(sample))
    .filter((sample) => isCompleteTask(sample))
    .filter((sample) => Boolean(sample.raw_assistant_summary?.trim()))
    .sort((a, b) => new Date(b.occurred_at).getTime() - new Date(a.occurred_at).getTime());
}

function compactText(value: string | undefined, max = 180): string {
  return (value ?? "").replace(/\s+/g, " ").trim().slice(0, max);
}

function hasSensitiveText(value: string): boolean {
  return /sk-[A-Za-z0-9_-]{16,}|api[_-]?key|password\s*[:=]|\/Users\/[^/\s]+/i.test(value);
}

function safeExample(sample: TaskSample): SkillBuilderExample[] {
  const input = compactText(sample.raw_prompt, 180);
  const output = compactText(sample.raw_assistant_summary, 320);
  if (!input || !output) return [];
  if ((sample.raw_prompt ?? "").length > 60 || (sample.raw_assistant_summary ?? "").length > 200) return [];
  if (hasSensitiveText(input) || hasSensitiveText(output)) return [];
  return [{ input, output }];
}

function taskObject(sample: TaskSample): string {
  const labels = sample.task_labels;
  const readableInputs = labels?.input_dependencies.map(readableLabel).filter(Boolean) ?? [];
  if (readableInputs.length > 0) return readableInputs.slice(0, 2).join("和");
  const prompt = sample.raw_prompt ?? "";
  if (/作文|文章/.test(prompt)) return "作文或文章";
  if (/diff|代码|文件/.test(prompt)) return "代码材料";
  if (/sql|表结构|指标/.test(prompt.toLowerCase())) return "数据查询需求";
  if (/prompt|提示词|对话风格|回答风格/.test(prompt.toLowerCase())) return "提示词或对话要求";
  return "输入材料";
}

function actionName(sample: TaskSample): string {
  const prompt = sample.raw_prompt ?? "";
  if (/翻译|改写/.test(prompt)) return "翻译或改写";
  if (/审查|检查|review/i.test(prompt)) return "审查";
  if (/校阅|打分/.test(prompt)) return "校阅评分";
  if (/设计|规划/.test(prompt)) return "设计规划";
  if (/总结|整理/.test(prompt)) return "整理总结";
  if (/修复|排查/.test(prompt)) return "排查修复";
  if (/生成|写/.test(prompt)) return "生成";
  if (/优化/.test(prompt)) return "优化";
  return "处理";
}

function templateName(sample: TaskSample): string {
  const taskType = `${sample.task_labels?.task_type.category}.${sample.task_labels?.task_type.subtype}`;
  const title = taskType ? titleForTaskType(taskType) : "重复任务工作流";
  if (title !== "重复任务工作流") return title;
  const action = actionName(sample);
  const object = taskObject(sample);
  return object === "输入材料" && action === "处理" ? "主动沉淀工作流" : `${object}${action}工作流`;
}

function processSteps(action: string): string[] {
  if (action.includes("翻译") || action.includes("改写")) {
    return [
      "理解输入内容中的主体、意图、上下文和关键细节",
      "将零散或抽象表达改写为更清晰、具体、符合目标场景的表达",
      "按用户要求输出最终结果，并避免添加无关解释"
    ];
  }
  if (action.includes("审查") || action.includes("校阅") || action.includes("评分")) {
    return [
      "确认待审查对象和关注维度",
      "按正确性、风险和边界条件逐项检查",
      "按影响程度组织发现并给出建议"
    ];
  }
  if (action.includes("生成") || action.includes("写") || action.includes("设计") || action.includes("规划")) {
    return [
      "确认目标、输入材料和输出格式",
      "提取关键约束并组织内容结构",
      "生成符合要求的结果并标注不确定信息"
    ];
  }
  return [
    "确认任务目标和输入材料",
    "按用户约束处理输入",
    "按指定输出格式生成结果"
  ];
}

function mostCommon(values: string[], fallback: string): string {
  const counts = new Map<string, number>();
  for (const value of values.map((item) => item.trim()).filter(Boolean)) counts.set(value, (counts.get(value) ?? 0) + 1);
  return [...counts.entries()].sort((a, b) => b[1] - a[1] || b[0].length - a[0].length)[0]?.[0] ?? fallback;
}

function topicTemplate(topic: string, samples: TaskSample[]): SkillBuilderTemplate {
  if (samples.length === 0) {
    return {
      name: `${topic}工作流`,
      purpose: `整理与 ${topic} 相关的重复任务，使处理步骤和输出格式可复用。`,
      triggers: {
        use_when: [`用户需要处理 ${topic} 相关任务，并希望获得稳定输出时使用。`],
        do_not_use_when: ["任务目标不明确，或缺少必要输入材料时不使用。"]
      },
      inputs: [`与 ${topic} 相关的原始材料`, "本次处理目标", "输出格式或风格要求"],
      process: [
        `确认 ${topic} 的处理目标和输入材料`,
        "提取用户明确要求和关键约束",
        "按稳定结构生成结果",
        "标注需要用户补充或确认的信息"
      ],
      output: ["处理后的结果", "关键修改或判断依据", "可继续补充的信息"],
      examples: []
    };
  }
  const rawInputCandidates = samples.flatMap(inputRequirements);
  const inputCandidates = samples.length >= 2 ? filterInputsBySelectedTurns(rawInputCandidates, samples) : [];
  const outputCandidates = samples.flatMap(outputLines);
  const action = mostCommon(samples.map(actionName), "处理");
  const object = mostCommon(samples.map(taskObject).filter((item) => item !== "输入材料"), topic);
  return {
    name: `${topic}工作流`,
    purpose: `将与 ${topic} 相关的${action}任务整理为可复用工作流，帮助用户稳定处理${object}并获得结构化结果。`,
    triggers: {
      use_when: [
        `用户明确提到 ${topic}，并希望复用前文或历史对话中的处理方式时使用。`,
        `用户要求继续、整理或沉淀 ${topic} 相关流程时使用。`
      ],
      do_not_use_when: [
        `任务与 ${topic} 无关时不使用。`,
        "任务目标不明确，或缺少必要输入材料时不使用。"
      ]
    },
    inputs: unique(inputCandidates).slice(0, 5).length > 0 ? unique(inputCandidates).slice(0, 5) : genericPlaceholder.inputs,
    process: processSteps(action),
    output: unique(outputCandidates).slice(0, 5).length > 0 ? unique(outputCandidates).slice(0, 5) : genericPlaceholder.output,
    examples: samples.flatMap(safeExample).slice(0, 1)
  };
}

function outputLines(sample: TaskSample): string[] {
  const prompt = sample.raw_prompt ?? "";
  const lines: string[] = [];
  const explicit = prompt.match(/(?:只输出|输出|给出|生成|返回|按.+?格式|不要|不需要)[^。；;\n]*/g) ?? [];
  for (const item of explicit) {
    const clean = item.replace(/\s+/g, " ").trim();
    if (clean.length >= 4 && clean.length <= 80) lines.push(clean);
  }
  const labels = sample.task_labels;
  if (lines.length < 2 && labels) lines.push(...sectionsForOutputGoal(labels.output_goal));
  const unique = [...new Set(lines)].slice(0, 5);
  return unique.length > 0 ? unique : genericPlaceholder.output;
}

function inputRequirements(sample: TaskSample): string[] {
  const labels = sample.task_labels;
  const fromLabels = labels?.input_dependencies.map(readableLabel).filter(Boolean) ?? [];
  const prompt = sample.raw_prompt ?? "";
  const inferred: string[] = [];
  if (/根据我输入|以下|这段|这些/.test(prompt)) inferred.push("需要处理的原始内容");
  if (/文件/.test(prompt)) inferred.push("相关文件");
  if (/diff/.test(prompt)) inferred.push("代码变更");
  if (/表结构/.test(prompt)) inferred.push("数据库表结构");
  if (/作文|文章/.test(prompt)) inferred.push("作文或文章原文");
  if (/用户反馈/.test(prompt)) inferred.push("用户反馈材料");
  if (/中文内容/.test(prompt)) inferred.push("中文内容");
  if (/对话风格|回答风格|交流原则/.test(prompt)) inferred.push("对话原则和回答风格要求");
  return [...new Set([...fromLabels, ...inferred])];
}

function triggerUseWhen(sample: TaskSample, action: string, object: string): string[] {
  const prompt = sample.raw_prompt ?? "";
  if (/对话风格|回答风格|奉承|直言不讳/.test(prompt)) {
    return ["用户明确要求调整 agent 的对话风格，并给出了应遵守或避免的表达原则。"];
  }
  if (/绘画|图像生成|提示词/.test(prompt) && /翻译|改写|英文/.test(prompt)) {
    return ["用户明确要求把中文内容翻译或改写成英文，并且目标是绘画 AI 或图像生成提示词。"];
  }
  return [`用户明确要求${action}${object}，并希望获得可复用、结构稳定的输出。`];
}

function triggerDoNotUseWhen(sample: TaskSample): string[] {
  const prompt = sample.raw_prompt ?? "";
  if (/对话风格|回答风格|奉承|直言不讳/.test(prompt)) {
    return [
      "用户只是要求完成普通翻译、总结、审查、生成或分析任务。",
      "用户需要情绪安慰、礼貌性社交回复，或明确要求鼓励式表达。"
    ];
  }
  return [
    "普通翻译、总结、审查、生成等相邻但不相同场景。",
    "目标不明确或缺少必要输入材料。"
  ];
}

export function templateFromTask(sample: TaskSample): SkillBuilderTemplate {
  const action = actionName(sample);
  const object = taskObject(sample);
  const output = outputLines(sample);
  const inputs = inputRequirements(sample);
  return {
    name: templateName(sample),
    purpose: `当用户需要${action}${object}并获得${output[0] ?? "结构化结果"}时使用。`,
    triggers: {
      use_when: triggerUseWhen(sample, action, object),
      do_not_use_when: triggerDoNotUseWhen(sample)
    },
    inputs: inputs.length > 0 ? inputs : genericPlaceholder.inputs,
    process: processSteps(action),
    output,
    examples: safeExample(sample)
  };
}

function hasConcreteObject(template: SkillBuilderTemplate): boolean {
  const haystack = [template.name, template.purpose, ...template.inputs, ...template.output].join(" ");
  return !/(输入材料|原始任务材料|期望处理目标|输出格式要求|结构化结果|关键判断|后续建议|主动沉淀工作流|重复任务工作流|触发词仍需人工核对)/.test(haystack);
}

const genericInputs = new Set([
  "输入材料",
  "任务目标",
  "相关文件",
  "原始任务材料",
  "期望处理目标",
  "输出格式要求",
  "待处理内容"
]);

export function isTemplateSpecific(template: SkillBuilderTemplate): boolean {
  const purpose = template.purpose.trim();
  const purposeSpecific = purpose.length >= 20 && purpose !== "当用户需要处理相关的处理任务时使用";
  const inputsSpecific = template.inputs.filter((input) => input.trim().length > 2 && !genericInputs.has(input.trim())).length >= 2;
  const outputSpecific = template.output.filter((item) => item.trim().length > 4).length >= 3;
  return purposeSpecific && inputsSpecific && outputSpecific;
}

export function skillBuilderLowConfidenceIssues(template: SkillBuilderTemplate): string[] {
  const issues: string[] = [];
  const purposeTooGeneric = template.name === genericPlaceholder.name || template.purpose.trim().length < 12 || ((/处理|生成|优化|总结/.test(template.purpose)) && !hasConcreteObject(template));
  const inputsEmptyOrSuspicious = template.inputs.length === 0 || template.inputs.some((input) => /CLI|命令|配置|builder_id|draft_id/i.test(input));
  const outputEmptyOrContainsToolText = template.output.length === 0 || template.output.some((item) => /build-skill|confirm|生成第一个草稿|确认这个工作流/i.test(item));
  if (purposeTooGeneric) issues.push("purpose_too_generic");
  if (inputsEmptyOrSuspicious) issues.push("inputs_suspicious");
  if (outputEmptyOrContainsToolText) issues.push("output_contains_tool_text");
  if (!isTemplateSpecific(template)) issues.push("template_too_generic");
  return issues;
}

function defaultPattern(taskType: string): CommonWorkflowPattern {
  const [category = "unknown", subtype = "other"] = taskType.split(".");
  return {
    task_type: { category, subtype },
    input_dependencies: [],
    output_goal: { category: "unknown", subtype: "other" },
    output_formats: [],
    tool_behaviors: [],
    fixed_contexts: [],
    constraints: []
  };
}

function parseRecommendationPattern(row: RecommendationBuilderRow): CommonWorkflowPattern {
  if (!row.common_pattern_json) return defaultPattern(row.task_type);
  try {
    return JSON.parse(row.common_pattern_json) as CommonWorkflowPattern;
  } catch {
    return defaultPattern(row.task_type);
  }
}

function promptsForRecommendation(database: Database, clusterId: string): string[] {
  return database.query<{ session_ref: string | null; task_summary: string | null; input_summary: string | null; output_summary: string | null }>(`
    SELECT session_ref, task_summary, input_summary, output_summary
    FROM task_samples
    WHERE cluster_id = ${sqlQuote(clusterId)}
  `).map((row) => [row.session_ref, row.task_summary, row.input_summary, row.output_summary].filter(Boolean).join("\n")).filter(Boolean);
}

function templateFromRecommendation(database: Database, row: RecommendationBuilderRow): SkillBuilderTemplate {
  const pattern = parseRecommendationPattern(row);
  const taskType = `${pattern.task_type.category}.${pattern.task_type.subtype}`;
  const presentation = buildWorkflowPresentation({
    taskType,
    commonPattern: pattern,
    prompts: promptsForRecommendation(database, row.cluster_id),
    reusabilityScore: row.reusability_score
  });
  const output = presentation.outputSections.length > 0 ? presentation.outputSections : genericPlaceholder.output;
  const inputs = presentation.inputRequirements.length > 0 ? presentation.inputRequirements : genericPlaceholder.inputs;
  const useWhen = [
    presentation.naturalTriggerDescription,
    ...presentation.triggers.map((trigger) => `用户使用「${trigger}」等表达触发这类任务。`)
  ].filter((item) => item.trim().length > 0);
  return {
    name: presentation.title || row.title || genericPlaceholder.name,
    purpose: presentation.naturalTriggerDescription || genericPlaceholder.purpose,
    triggers: {
      use_when: useWhen.length > 0 ? [...new Set(useWhen)] : genericPlaceholder.triggers.use_when,
      do_not_use_when: [
        "一次性探索、目标不明确或缺少必要输入材料时不使用。",
        "与现有 skill 高度重叠时不直接创建新 skill。"
      ]
    },
    inputs,
    process: genericPlaceholder.process,
    output,
    examples: []
  };
}

export function validateSkillBuilderTemplate(template: SkillBuilderTemplate): { missing_fields: string[]; blocking: boolean } {
  const missing: string[] = [];
  if (!template.purpose.trim()) missing.push("purpose");
  if (template.triggers.use_when.length === 0) missing.push("triggers.use_when");
  if (template.triggers.do_not_use_when.length === 0) missing.push("triggers.do_not_use_when");
  if (template.inputs.length === 0) missing.push("inputs");
  if (template.process.length < 3) missing.push("process");
  if (template.output.length < 2) missing.push("output");
  if (template.examples.length === 0) missing.push("examples");
  const blocking = missing.some((field) => field !== "examples");
  return { missing_fields: missing, blocking };
}

function confirmMissingFields(template: SkillBuilderTemplate): string[] {
  const missing: string[] = [];
  if (!template.purpose.trim()) missing.push("缺少用途");
  if (template.inputs.length === 0) missing.push("缺少输入材料");
  if (template.output.length === 0) missing.push("缺少输出格式");
  return missing;
}

function hasOverrides(overrides: SkillBuilderConfirmOverrides = {}): boolean {
  return Boolean(
    overrides.name?.trim() ||
    overrides.purpose?.trim() ||
    (overrides.useWhen && overrides.useWhen.length > 0) ||
    (overrides.doNotUseWhen && overrides.doNotUseWhen.length > 0) ||
    (overrides.triggers && overrides.triggers.length > 0) ||
    (overrides.inputs && overrides.inputs.length > 0) ||
    (overrides.process && overrides.process.length > 0) ||
    (overrides.output && overrides.output.length > 0) ||
    overrides.examples !== undefined
  );
}

function applyOverrides(template: SkillBuilderTemplate, overrides: SkillBuilderConfirmOverrides = {}): SkillBuilderTemplate {
  return {
    ...template,
    name: overrides.name?.trim() || template.name,
    purpose: overrides.purpose?.trim() || template.purpose,
    triggers: {
      use_when: overrides.useWhen && overrides.useWhen.length > 0 ? overrides.useWhen : (overrides.triggers && overrides.triggers.length > 0 ? overrides.triggers : template.triggers.use_when),
      do_not_use_when: overrides.doNotUseWhen && overrides.doNotUseWhen.length > 0 ? overrides.doNotUseWhen : template.triggers.do_not_use_when
    },
    inputs: overrides.inputs && overrides.inputs.length > 0 ? overrides.inputs : template.inputs,
    process: overrides.process && overrides.process.length > 0 ? overrides.process : template.process,
    output: overrides.output && overrides.output.length > 0 ? overrides.output : template.output,
    examples: overrides.examples !== undefined ? overrides.examples : template.examples
  };
}

export async function buildSkillFromLastTask(database: Database, options: { refiner?: SkillBuilderRefiner; disableAi?: boolean; topic?: string } = {}): Promise<SkillBuilderStartResult> {
  const normalizedTopic = options.topic ? normalizeTopic(options.topic) : "";
  const topicRetrieval = normalizedTopic ? selectTopicRelevantTurns(allRecentCompleteTasks().reverse(), normalizedTopic) : null;
  const topicSamples = topicRetrieval?.selectedTurns ?? [];
  const sample = normalizedTopic ? topicSamples.at(-1) ?? null : latestCompleteTask();
  if (!sample) {
    if (!normalizedTopic) return { status: "not_found", message: "未找到可沉淀的最近任务，请提供要沉淀的任务描述。" };
  }
  const ruleTemplate = normalizedTopic ? topicTemplate(normalizedTopic, topicSamples) : templateFromTask(sample!);
  const refined = sample
    ? await (options.refiner ?? defaultSkillBuilderRefiner(options.disableAi)).refine({ sample, ruleTemplate })
    : {
        template: ruleTemplate,
        refinement: {
          mode: "rules_only" as const,
          confidence: 0.45,
          changed_fields: [],
          review_notes: ["没有找到足够相关的上下文，已生成可编辑的主题初稿。"],
          fallback_reason: "topic_no_match"
        }
      };
  const template = refined.template;
  const validation = validateSkillBuilderTemplate(template);
  const issues = skillBuilderLowConfidenceIssues(template);
  if (topicRetrieval) issues.push(...topicRetrieval.issues);
  if (normalizedTopic && topicSamples.length < 2) issues.push("input_from_default_needs_review");
  const uniqueIssues = [...new Set(issues)];
  const confidence = uniqueIssues.length > 0 ? "low" : "high";
  const now = new Date().toISOString();
  const builderId = randomUUID();
  database.exec(`
    INSERT INTO skill_builder_sessions (id, source, source_session_ref, template_json, missing_fields_json, refinement_json, status, draft_id, created_at, updated_at)
    VALUES (${[
      builderId,
      normalizedTopic ? "topic" : "last_task",
      normalizedTopic ? `topic:${normalizedTopic}` : sample!.session_ref,
      JSON.stringify(template),
      JSON.stringify(validation.missing_fields),
      JSON.stringify(refined.refinement),
      "needs_confirmation",
      null,
      now,
      now
    ].map(sqlQuote).join(", ")});
  `);
  return {
    status: "needs_confirmation",
    confidence,
    builder_id: builderId,
    topic: normalizedTopic || undefined,
    template,
    refinement: refined.refinement,
    editable_fields: ["name", "purpose", "triggers", "inputs", "process", "output", "examples"],
    issues: uniqueIssues,
    missing_fields: validation.missing_fields,
    message: normalizedTopic
      ? `这是根据「${normalizedTopic}」相关上下文生成的初步模板，请确认或修改后再生成草稿。`
      : confidence === "low" ? "这是根据最近任务生成的初步模板，请确认或修改后再生成草稿。" : "我根据最近任务生成了六段式 skill 模板，请确认后生成草稿。",
    actions: [
      {
        label: "确认生成草稿",
        command: companionCommand(`build-skill-confirm ${builderId} --json`),
        description: "根据当前 6 段式模板生成 SKILL.md 草稿。"
      }
    ]
  };
}

export function buildSkillFromRecommendation(database: Database, recommendationId: string): SkillBuilderStartResult {
  const row = database.get<RecommendationBuilderRow>(`
    SELECT r.id, r.title, r.cluster_id, c.task_type, c.common_pattern_json, c.reusability_score
    FROM recommendations r
    JOIN task_clusters c ON c.id = r.cluster_id
    WHERE r.id = ${sqlQuote(recommendationId)}
    LIMIT 1
  `);
  if (!row) return { status: "not_found", message: `未找到推荐：${recommendationId}` };

  const template = templateFromRecommendation(database, row);
  const validation = validateSkillBuilderTemplate(template);
  const issues = skillBuilderLowConfidenceIssues(template);
  const confidence = issues.length > 0 ? "low" : "high";
  const now = new Date().toISOString();
  const builderId = randomUUID();
  database.exec(`
    INSERT INTO skill_builder_sessions (id, source, source_session_ref, template_json, missing_fields_json, refinement_json, status, draft_id, created_at, updated_at)
    VALUES (${[
      builderId,
      "recommendation",
      `recommendation:${recommendationId}`,
      JSON.stringify(template),
      JSON.stringify(validation.missing_fields),
      JSON.stringify({ mode: "rules_only", confidence: confidence === "high" ? 0.75 : 0.55, changed_fields: [], review_notes: confidence === "low" ? ["这份模板来自重复任务推荐，请重点核对用途、输入材料和输出格式。"] : [] }),
      "needs_confirmation",
      null,
      now,
      now
    ].map(sqlQuote).join(", ")});
  `);
  return {
    status: "needs_confirmation",
    confidence,
    builder_id: builderId,
    template,
    editable_fields: ["name", "purpose", "triggers", "inputs", "process", "output", "examples"],
    issues,
    missing_fields: validation.missing_fields,
    message: confidence === "low" ? "这是根据推荐整理出的初步模板，请确认或修改后再生成草稿。" : "我根据这条推荐生成了六段式 skill 模板，请确认后生成草稿。",
    actions: [
      {
        label: "确认生成草稿",
        command: companionCommand(`build-skill-confirm ${builderId} --json`),
        description: "根据当前 6 段式模板生成 SKILL.md 草稿。"
      }
    ]
  };
}

function skillMetadata(name: string, description: string): string {
  return `---
name: ${name.replaceAll("\n", " ").replaceAll('"', "").trim() || "主动沉淀工作流"}
description: ${description.replaceAll("\n", " ").replaceAll('"', "'").trim()}
---

`;
}

function skillMarkdown(template: SkillBuilderTemplate): string {
  const examples = template.examples[0]
    ? `输入：
${template.examples[0].input}

输出：
${template.examples[0].output}`
    : "建议补充真实示例。";
  return `${skillMetadata(template.name, template.purpose)}<!-- 此草稿由 SkillSense 根据历史任务生成，请确认用途、输入和输出格式后再安装。 -->

# ${template.name}

## Purpose
${template.purpose}

## When to Use
${template.triggers.use_when.map((item) => `- ${item}`).join("\n")}

## When Not to Use
${template.triggers.do_not_use_when.map((item) => `- ${item}`).join("\n")}

## Required Inputs
${template.inputs.map((item) => `- ${item}`).join("\n")}

## Process
${template.process.map((item, index) => `${index + 1}. ${item}`).join("\n")}

## Output Format
${template.output.map((item) => `- ${item}`).join("\n")}

## Examples
${examples}
`;
}

export function confirmSkillBuilder(database: Database, builderId: string, overrides: SkillBuilderConfirmOverrides = {}): SkillBuilderConfirmResult {
  const row = database.get<BuilderRow>(`SELECT * FROM skill_builder_sessions WHERE id = ${sqlQuote(builderId)} LIMIT 1`);
  if (!row) return { status: "not_found", message: `未找到 skill builder: ${builderId}` };
  const template = applyOverrides(JSON.parse(row.template_json) as SkillBuilderTemplate, overrides);
  const validation = validateSkillBuilderTemplate(template);
  const blockingMissing = confirmMissingFields(template);
  if (blockingMissing.length > 0) {
    return {
      status: "needs_confirmation",
      builder_id: builderId,
      template,
      missing_fields: blockingMissing,
      errors: blockingMissing,
      message: "请补充必要信息后再生成草稿。"
    };
  }
  const draftId = randomUUID();
  const draftPath = path.join(paths.drafts, draftId);
  ensureDir(draftPath);
  const markdown = skillMarkdown(template);
  fs.writeFileSync(path.join(draftPath, "SKILL.md"), markdown, "utf8");
  const quality = checkSkillMarkdown(markdown);
  const now = new Date().toISOString();
  writeJson(path.join(draftPath, "meta.json"), {
    source: "user_built",
    builder_id: builderId,
    template,
    missing_fields: validation.missing_fields,
    refinement: row.refinement_json ? JSON.parse(row.refinement_json) : null,
    status: "needs_review"
  });
  database.exec(`
    INSERT INTO drafts (id, recommendation_id, path, status, presentation_confidence, confirmation_issues_json, draft_suggestions_json, source, agent_targets, quality_check_json, created_at, updated_at)
    VALUES (${[
      draftId,
      `build-skill:${builderId}`,
      draftPath,
      "needs_review",
      "low",
      JSON.stringify([]),
      JSON.stringify(validation.missing_fields.includes("examples") ? ["missing_examples"] : []),
      "user_built",
      JSON.stringify(["codex", "claude"]),
      JSON.stringify(quality),
      now,
      now
    ].map(sqlQuote).join(", ")});
    UPDATE skill_builder_sessions
    SET status = 'drafted',
        draft_id = ${sqlQuote(draftId)},
        template_json = ${sqlQuote(JSON.stringify(template))},
        missing_fields_json = ${sqlQuote(JSON.stringify(validation.missing_fields))},
        updated_at = ${sqlQuote(now)}
    WHERE id = ${sqlQuote(builderId)};
  `);
  if (row.source === "recommendation" && row.source_session_ref?.startsWith("recommendation:")) {
    const recommendationId = row.source_session_ref.slice("recommendation:".length);
    database.exec(`UPDATE recommendations SET status = 'drafted', updated_at = ${sqlQuote(now)} WHERE id = ${sqlQuote(recommendationId)};`);
  }
  return {
    status: "draft_created",
    builder_id: builderId,
    draft_id: draftId,
    draft_path: draftPath,
    path: draftPath,
    used_overrides: hasOverrides(overrides),
    template,
    missing_fields: validation.missing_fields,
    message: "已根据确认后的模板生成 skill 草稿。",
    quality_check: quality
  };
}
