import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { Database, sqlQuote } from "./db";
import { ensureDir, writeJson } from "./fs";
import { paths } from "./paths";
import { checkSkillMarkdown } from "./quality-checker";
import { Recommendation } from "../types";
import { CommonWorkflowPattern } from "./workflow-pattern";
import {
  buildWorkflowPresentation,
  ConstraintStat,
  taskTypeExamples,
  WorkflowPresentation
} from "./workflow-presentation";

type DraftStatus = "created" | "needs_review" | "ready" | "installed";

interface RecommendationWithCluster extends Recommendation {
  task_type: string;
  agent: string;
  workspace_hash: string;
  common_pattern_json: string | null;
  variation_points_json: string | null;
  reusability_score: number | null;
}

interface SampleContextRow {
  session_ref: string | null;
  task_summary: string | null;
  input_summary: string | null;
  output_summary: string | null;
  constraints_json: string | null;
}

function skillMetadata(name: string, description: string): string {
  const cleanName = name.replaceAll("\n", " ").replaceAll('"', "").trim() || "SkillSense workflow";
  const cleanDescription = description.replaceAll("\n", " ").replaceAll('"', "'").trim();
  return `---
name: ${cleanName}
description: ${cleanDescription}
---

`;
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

function parsePattern(row: RecommendationWithCluster): CommonWorkflowPattern {
  if (!row.common_pattern_json) return defaultPattern(row.task_type);
  try {
    return JSON.parse(row.common_pattern_json) as CommonWorkflowPattern;
  } catch {
    return defaultPattern(row.task_type);
  }
}

function sampleContext(database: Database, clusterId: string): { prompts: string[]; constraintStats: ConstraintStat[] } {
  const rows = database.query<SampleContextRow>(`
    SELECT session_ref, task_summary, input_summary, output_summary, constraints_json
    FROM task_samples
    WHERE cluster_id = ${sqlQuote(clusterId)}
  `);
  const prompts = rows
    .map((row) => [row.session_ref, row.task_summary, row.input_summary, row.output_summary].filter(Boolean).join("\n"))
    .filter(Boolean);
  const counts = new Map<string, number>();
  for (const row of rows) {
    let constraints: string[] = [];
    try {
      constraints = JSON.parse(row.constraints_json ?? "[]") as string[];
    } catch {
      constraints = [];
    }
    for (const constraint of new Set(constraints)) counts.set(constraint, (counts.get(constraint) ?? 0) + 1);
  }
  const total = Math.max(1, rows.length);
  const constraintStats = [...counts.entries()].map(([name, count]) => ({
    name,
    count,
    coverage: count / total
  }));
  return { prompts, constraintStats };
}

function statusForDraft(quality: ReturnType<typeof checkSkillMarkdown>, presentationReasons: string[]): DraftStatus {
  return quality.passed && presentationReasons.length === 0 ? "ready" : "needs_review";
}

function triggerLine(presentation: WorkflowPresentation): string {
  if (presentation.triggers.length === 0) return "建议触发词，建议核对";
  return presentation.triggers.join("、");
}

function inputBlock(presentation: WorkflowPresentation): string {
  if (presentation.inputRequirements.length === 0) {
    return "<!-- 未能识别稳定输入依赖。建议手动补充你通常会提供的材料，例如文件、文本、日志、表结构、评分标准或业务背景。 -->";
  }
  return presentation.inputRequirements.map((item) => `- ${item}`).join("\n");
}

function constraintBlock(presentation: WorkflowPresentation): string {
  if (presentation.constraintHints.length === 0) return "- 标注不确定信息和需要用户确认的假设";
  return presentation.constraintHints.map((item) => `- ${item}`).join("\n");
}

function exampleBlock(taskType: string): string {
  const example = taskTypeExamples[taskType];
  if (!example) return "<!-- 建议补充真实示例。当前任务类型还没有预置示例，但这不会单独阻止安装。 -->";
  return `输入：
${example.input}

输出：
${example.output}`;
}

function skillBody(presentation: WorkflowPresentation, taskType: string): string {
  const lowTriggerNote = presentation.triggerConfidence === "low"
    ? "\n<!-- 这些触发词来自历史命中，建议人工核对。 -->"
    : "";
  const reviewNote = presentation.presentationConfidence === "low"
    ? "\n<!-- 这个草稿置信度较低，请重点核对触发场景、输入要求和输出格式。编辑完成后运行 skillsense check <draft_id> 重新检查。 -->"
    : "\n<!-- 编辑完成后运行 skillsense check <draft_id> 重新检查。 -->";
  return `${skillMetadata(presentation.title, `当用户需要处理「${presentation.title}」这类高频、结构稳定的任务时使用。`)}# ${presentation.title}

## Description
${presentation.naturalTriggerDescription}
${reviewNote}

触发词包括：${triggerLine(presentation)}。${lowTriggerNote}

不适用于：一次性探索、目标不明确、缺少必要输入材料，或与现有 skill 高度重叠的任务。

## Instructions
执行此 skill 前，用户需要提供：
${inputBlock(presentation)}

执行步骤：
1. 确认任务目标和输入材料
2. 按稳定约束处理输入
3. 按指定输出结构组织结果
4. 标注不确定信息和需要用户确认的假设

输出格式：
${presentation.outputSections.map((item) => `- ${item}`).join("\n")}

额外要求：
${constraintBlock(presentation)}

## Examples
${exampleBlock(taskType)}
`;
}

export function buildPresentationForRecommendation(database: Database, rec: RecommendationWithCluster): WorkflowPresentation {
  const pattern = parsePattern(rec);
  const taskType = `${pattern.task_type.category}.${pattern.task_type.subtype}`;
  const context = sampleContext(database, rec.cluster_id);
  return buildWorkflowPresentation({
    taskType,
    commonPattern: pattern,
    prompts: context.prompts,
    constraintStats: context.constraintStats,
    reusabilityScore: rec.reusability_score
  });
}

export function createDraft(database: Database, recommendationId: string, enhance = false): { draft_id?: string; path?: string; message: string; quality_check?: unknown; status?: DraftStatus; needs_review_reasons?: string[] } {
  if (enhance) {
    return { message: "历史片段增强模式暂未实现。" };
  }
  const rec = database.get<RecommendationWithCluster>(`
    SELECT r.*, c.task_type, c.agent, c.workspace_hash, c.common_pattern_json, c.variation_points_json, c.reusability_score
    FROM recommendations r
    JOIN task_clusters c ON c.id = r.cluster_id
    WHERE r.id = ${sqlQuote(recommendationId)}
    LIMIT 1
  `);
  if (!rec) return { message: `未找到 recommendation: ${recommendationId}` };

  const pattern = parsePattern(rec);
  const taskType = `${pattern.task_type.category}.${pattern.task_type.subtype}`;
  const presentation = buildPresentationForRecommendation(database, rec);
  const draftId = randomUUID();
  const draftPath = path.join(paths.drafts, draftId);
  ensureDir(draftPath);
  const markdown = skillBody(presentation, taskType);
  const skillPath = path.join(draftPath, "SKILL.md");
  fs.writeFileSync(skillPath, markdown, "utf8");
  const quality = checkSkillMarkdown(markdown);
  const status = statusForDraft(quality, presentation.needsReviewReasons);
  const now = new Date().toISOString();
  const meta = {
    draft_id: draftId,
    recommendation_id: recommendationId,
    generated_at: now,
    agent_targets: ["codex", "claude"],
    presentation,
    presentation_confidence: presentation.presentationConfidence,
    confirmation_issues: presentation.blockingIssues,
    draft_suggestions: presentation.nonBlockingSuggestions,
    status,
    needs_review_reasons: presentation.needsReviewReasons,
    quality_check: quality
  };
  writeJson(path.join(draftPath, "meta.json"), meta);

  database.exec(`
    INSERT INTO drafts (id, recommendation_id, path, status, presentation_confidence, confirmation_issues_json, draft_suggestions_json, source, agent_targets, quality_check_json, created_at, updated_at)
    VALUES (${[
      draftId,
      recommendationId,
      draftPath,
      status,
      presentation.presentationConfidence,
      JSON.stringify(presentation.blockingIssues),
      JSON.stringify(presentation.nonBlockingSuggestions),
      "recommendation",
      JSON.stringify(["codex", "claude"]),
      JSON.stringify(quality),
      now,
      now
    ].map(sqlQuote).join(", ")});
    UPDATE recommendations SET status = 'drafted', updated_at = ${sqlQuote(now)} WHERE id = ${sqlQuote(recommendationId)};
  `);

  return {
    draft_id: draftId,
    path: draftPath,
    message: status === "ready" ? "已生成 SKILL.md 草稿，检查通过后可安装。" : "已生成 SKILL.md 草稿，但仍需人工核对。",
    quality_check: quality,
    status,
    needs_review_reasons: presentation.needsReviewReasons
  };
}

export interface ConfirmedWorkflowInput {
  purpose: string;
  trigger_scenario: string;
  input_requirements: string[];
  output_format: string;
  non_goals?: string;
  common_keywords?: string[];
  stable_signals?: string[];
}

function userFacingKeywords(values: string[] | undefined): string[] {
  return [...new Set((values ?? [])
    .map((item) => item.trim())
    .filter((item) => item.length > 0)
    .filter((item) => !item.includes("_"))
    .filter((item) => !/^(unknown|other|markdown|sections|input|output|outputs|uses)$/i.test(item)))];
}

function outputFormatLines(value: string): string[] {
  return value
    .split(/\n|；|;/)
    .map((item) => item.replace(/^[-*]\s*/, "").trim())
    .filter(Boolean);
}

function confirmedWorkflowSkillBody(input: ConfirmedWorkflowInput): string {
  const title = input.purpose || "重复工作流";
  const cleanKeywords = userFacingKeywords(input.common_keywords);
  const keywords = cleanKeywords.length ? cleanKeywords.join("、") : "建议触发词，建议核对";
  const nonGoals = input.non_goals
    ? input.non_goals.replace(/^不适用于[:：]?\s*/, "")
    : "目标不清晰、缺少输入材料或一次性探索任务。";
  const outputLines = outputFormatLines(input.output_format);
  return `${skillMetadata(title, `${input.purpose}。${input.trigger_scenario}`)}# ${title}

## Description
${input.purpose}

${input.trigger_scenario}

<!-- 这个草稿来自用户主动捕获或确认，请重点核对触发场景、输入要求和输出格式。编辑完成后运行 skillsense check <draft_id> 重新检查。 -->

触发词包括：${keywords}。
<!-- 这些触发词来自用户确认内容，建议人工核对。 -->
不适用于：${nonGoals}

## Instructions
执行此 skill 前，用户需要提供：
${input.input_requirements.map((item) => `- ${item}`).join("\n")}

执行步骤：
1. 确认用户提供的材料和修改目标
2. 按用户确认的工作流用途整理输入内容
3. 根据稳定信号检查遗漏、重复、表达风格或结构问题
4. 输出可执行的修改建议，并标注需要用户核对的假设

输出格式：
${(outputLines.length >= 3 ? outputLines : ["总体判断", "具体建议", "需要确认的信息"]).map((item) => `- ${item}`).join("\n")}

额外要求：
- 标注不确定信息和需要用户确认的假设
${input.stable_signals?.length ? input.stable_signals.map((item) => `- ${item}`).join("\n") : ""}

## Examples
<!-- 建议补充真实示例。当前工作流来自用户确认内容，暂未生成示例，但这不会单独阻止安装。 -->
`;
}

export function createDraftFromConfirmedWorkflow(database: Database, queueItemId: string, input: ConfirmedWorkflowInput): { draft_id?: string; path?: string; message: string; quality_check?: unknown; status?: DraftStatus } {
  const row = database.get<{ id: string; cluster_id: string; keywords_json: string | null; stable_signals_json: string | null }>(
    `SELECT id, cluster_id, keywords_json, stable_signals_json FROM workflow_confirmation_queue WHERE id = ${sqlQuote(queueItemId)} LIMIT 1`
  );
  if (!row) return { message: `未找到需要确认的工作流: ${queueItemId}` };
  const fullInput = {
    ...input,
    common_keywords: input.common_keywords ?? JSON.parse(row.keywords_json ?? "[]"),
    stable_signals: input.stable_signals ?? JSON.parse(row.stable_signals_json ?? "[]")
  };
  const draftId = randomUUID();
  const draftPath = path.join(paths.drafts, draftId);
  ensureDir(draftPath);
  const markdown = confirmedWorkflowSkillBody(fullInput);
  fs.writeFileSync(path.join(draftPath, "SKILL.md"), markdown, "utf8");
  const quality = checkSkillMarkdown(markdown);
  const status: DraftStatus = "needs_review";
  const now = new Date().toISOString();
  writeJson(path.join(draftPath, "meta.json"), {
    draft_id: draftId,
    source: "user_confirmed_workflow",
    queue_item_id: queueItemId,
    cluster_id: row.cluster_id,
    user_confirmed_workflow: fullInput,
    classification_override: fullInput,
    generated_at: now,
    status,
    quality_check: quality
  });
  const confirmationRecord = {
    user_confirmed_workflow: fullInput,
    classification_override: fullInput
  };
  database.exec(`
    INSERT INTO drafts (id, recommendation_id, path, status, presentation_confidence, confirmation_issues_json, draft_suggestions_json, source, agent_targets, quality_check_json, created_at, updated_at)
    VALUES (${[
      draftId,
      `workflow-confirmation:${queueItemId}`,
      draftPath,
      status,
      "low",
      JSON.stringify(["single_sample", "needs_user_confirmation"]),
      JSON.stringify(["review_trigger_input_output", "missing_examples"]),
      "user_confirmed",
      JSON.stringify(["codex", "claude"]),
      JSON.stringify(quality),
      now,
      now
    ].map(sqlQuote).join(", ")});
    UPDATE workflow_confirmation_queue
    SET confirmation_status = 'confirmed',
        user_confirmed_workflow_json = ${sqlQuote(JSON.stringify(confirmationRecord))},
        updated_at = ${sqlQuote(now)}
    WHERE id = ${sqlQuote(queueItemId)};
  `);
  return { draft_id: draftId, path: draftPath, message: "已根据确认内容生成 needs_review 草稿，请先核对触发场景、输入要求和输出形式。", quality_check: quality, status };
}
