import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { Database, sqlQuote } from "./db";
import { loadConfig } from "./config";
import { codexSamplesFromPaths } from "../adapters/codex";
import { enrichTaskSample } from "./task-labeler";
import { CommonWorkflowPattern } from "./workflow-pattern";
import { buildWorkflowPresentation, topConstraintHints } from "./workflow-presentation";
import { ensureDir, writeJson } from "./fs";
import { paths } from "./paths";
import { checkSkillMarkdown } from "./quality-checker";
import { TaskSample } from "../types";
import { isCompleteTaskSample, isLowInfoFollowupText, isSkillSenseNoiseSample } from "./workflow-noise";

interface CaptureSummary {
  purpose: string;
  triggerCondition: string;
  inputRequirements: string[];
  outputFormat: string[];
  constraints: string[];
  nonGoals: string;
  sampleSummary: string[];
}

interface CaptureRow {
  id: string;
  source_session_ref: string | null;
  source_task_sample_id: string | null;
  status: string;
  summary_json: string | null;
}

function isCompleteTask(sample: TaskSample): boolean {
  return isCompleteTaskSample(sample);
}

function isLowInfoFollowup(sample: TaskSample): boolean {
  return isLowInfoFollowupText(sample.raw_prompt ?? "");
}

function isSkillsenseNoise(sample: TaskSample): boolean {
  return isSkillSenseNoiseSample(sample);
}

function patternForSample(sample: TaskSample): CommonWorkflowPattern {
  const enriched = enrichTaskSample(sample);
  return {
    task_type: enriched.task_labels!.task_type,
    input_dependencies: enriched.task_labels!.input_dependencies,
    output_goal: enriched.task_labels!.output_goal,
    output_formats: enriched.task_labels!.output_formats,
    tool_behaviors: enriched.task_labels!.tool_behaviors,
    fixed_contexts: enriched.task_labels!.fixed_contexts,
    constraints: enriched.constraints ?? []
  };
}

function summaryForSample(sample: TaskSample): CaptureSummary {
  const enriched = enrichTaskSample(sample);
  const pattern = patternForSample(enriched);
  const taskType = `${pattern.task_type.category}.${pattern.task_type.subtype}`;
  const presentation = buildWorkflowPresentation({
    taskType,
    commonPattern: pattern,
    prompts: [enriched.raw_prompt ?? enriched.session_ref, enriched.task_summary ?? "", enriched.output_summary ?? ""].filter(Boolean),
    reusabilityScore: 0.5
  });
  const constraints = topConstraintHints(undefined, pattern.constraints);
  return {
    purpose: presentation.title === "重复任务工作流" ? "" : presentation.title,
    triggerCondition: presentation.naturalTriggerDescription,
    inputRequirements: presentation.inputRequirements,
    outputFormat: presentation.outputSections,
    constraints,
    nonGoals: "不适用于一次性探索、目标不明确或缺少必要输入材料的任务。",
    sampleSummary: presentation.sampleSummary
  };
}

function emptyFieldCount(summary: CaptureSummary): number {
  return [
    summary.purpose,
    summary.triggerCondition,
    summary.inputRequirements.length > 0 ? "input" : "",
    summary.outputFormat.length > 0 ? "output" : "",
    summary.constraints.length > 0 ? "constraints" : "",
    summary.nonGoals
  ].filter((value) => !value).length;
}

function skillMetadata(name: string, description: string): string {
  return `---
name: ${name.replaceAll("\n", " ").replaceAll('"', "").trim() || "捕获的工作流"}
description: ${description.replaceAll("\n", " ").replaceAll('"', "'").trim()}
---

`;
}

function capturedSkill(summary: CaptureSummary): string {
  const title = summary.purpose || "重复任务工作流";
  return `${skillMetadata(title, summary.triggerCondition)}# ${title}

## Description
${summary.triggerCondition || "<!-- 请补充这个 skill 应该在什么场景触发。 -->"}

<!-- 这个草稿来自单次主动捕获，请重点核对触发场景、输入要求和输出格式。编辑完成后运行 skillsense check <draft_id> 重新检查。 -->

触发词包括：建议触发词，建议核对。

不适用于：${summary.nonGoals || "目标不明确、缺少输入材料或一次性探索任务。"}

## Instructions
执行此 skill 前，用户需要提供：
${summary.inputRequirements.length ? summary.inputRequirements.map((item) => `- ${item}`).join("\n") : "<!-- 请补充使用前必须提供的材料。 -->"}

执行步骤：
1. 确认任务目标和输入材料
2. 按用户确认的工作流要求处理输入
3. 按指定输出结构组织结果
4. 标注不确定信息和需要用户确认的假设

输出格式：
${summary.outputFormat.length ? summary.outputFormat.map((item) => `- ${item}`).join("\n") : ["总体结果", "关键发现", "需要确认的信息"].map((item) => `- ${item}`).join("\n")}

额外要求：
${summary.constraints.length ? summary.constraints.map((item) => `- ${item}`).join("\n") : "- 标注不确定信息和需要用户确认的假设"}

## Examples
<!-- 建议补充真实示例。当前草稿来自单次主动捕获，暂未生成示例，但这不会单独阻止安装。 -->
`;
}

export function captureLast(database: Database): { status: string; capture_id?: string; summary?: CaptureSummary; message: string } {
  const config = loadConfig();
  const samples = codexSamplesFromPaths(config.agents.codex.session_paths)
    .filter((sample) => !isSkillsenseNoise(sample) && !isLowInfoFollowup(sample) && isCompleteTask(sample))
    .sort((a, b) => new Date(b.occurred_at).getTime() - new Date(a.occurred_at).getTime());
  const sample = samples[0];
  if (!sample) return { status: "not_found", message: "未找到最近完成的 Codex 任务。" };
  const summary = summaryForSample(sample);
  const now = new Date().toISOString();
  const captureId = randomUUID();
  database.exec(`
    INSERT INTO captured_workflows (id, source_session_ref, source_task_sample_id, status, summary_json, user_confirmation_json, draft_id, created_at, updated_at)
    VALUES (${[
      captureId,
      sample.session_ref,
      sample.id,
      "needs_confirmation",
      JSON.stringify(summary),
      null,
      null,
      now,
      now
    ].map(sqlQuote).join(", ")});
  `);
  return { status: "needs_confirmation", capture_id: captureId, summary, message: "已找到最近完成的任务，请确认摘要后再生成草稿。" };
}

export function captureConfirm(database: Database, captureId: string): { status: string; draft_id?: string; path?: string; message: string; summary?: CaptureSummary; quality_check?: unknown } {
  const row = database.get<CaptureRow>(`SELECT * FROM captured_workflows WHERE id = ${sqlQuote(captureId)} LIMIT 1`);
  if (!row) return { status: "not_found", message: `未找到 capture: ${captureId}` };
  const summary = JSON.parse(row.summary_json ?? "{}") as CaptureSummary;
  if (emptyFieldCount(summary) >= 3) {
    return { status: "needs_more_info", summary, message: "摘要信息不足，无法生成可用草稿。请补充用途、触发场景、输入要求或输出形式。" };
  }
  const draftId = randomUUID();
  const draftPath = path.join(paths.drafts, draftId);
  ensureDir(draftPath);
  const markdown = capturedSkill(summary);
  fs.writeFileSync(path.join(draftPath, "SKILL.md"), markdown, "utf8");
  const quality = checkSkillMarkdown(markdown);
  const now = new Date().toISOString();
  const status = "needs_review";
  writeJson(path.join(draftPath, "meta.json"), {
    draft_id: draftId,
    source: "user_captured",
    capture_id: captureId,
    presentation_confidence: "low",
    confirmation_issues: ["single_sample", "needs_user_confirmation"],
    draft_suggestions: ["review_trigger_input_output", "missing_examples"],
    quality_check: quality
  });
  database.exec(`
    INSERT INTO drafts (id, recommendation_id, path, status, presentation_confidence, confirmation_issues_json, draft_suggestions_json, source, agent_targets, quality_check_json, created_at, updated_at)
    VALUES (${[
      draftId,
      `capture:${captureId}`,
      draftPath,
      status,
      "low",
      JSON.stringify(["single_sample", "needs_user_confirmation"]),
      JSON.stringify(["review_trigger_input_output", "missing_examples"]),
      "user_captured",
      JSON.stringify(["codex", "claude"]),
      JSON.stringify(quality),
      now,
      now
    ].map(sqlQuote).join(", ")});
    UPDATE captured_workflows
    SET status = 'drafted', user_confirmation_json = ${sqlQuote(JSON.stringify(summary))}, draft_id = ${sqlQuote(draftId)}, updated_at = ${sqlQuote(now)}
    WHERE id = ${sqlQuote(captureId)};
  `);
  return { status, draft_id: draftId, path: draftPath, summary, quality_check: quality, message: "已根据最近任务生成 needs_review 草稿。" };
}
