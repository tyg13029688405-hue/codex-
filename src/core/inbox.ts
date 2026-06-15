import { Database, sqlQuote } from "./db";
import { Recommendation } from "../types";
import { companionCommand } from "./companion-command";
import { buildWorkflowPresentation, WorkflowPresentation } from "./workflow-presentation";
import { CommonWorkflowPattern } from "./workflow-pattern";

export interface InboxAction {
  action: string;
  label: string;
  command: string;
  description: string;
}

export interface InboxItem extends Recommendation {
  agent: string;
  workspace_hash: string;
  task_type: string;
  common_pattern_json: string | null;
  reusability_score: number | null;
  ignored_until: string | null;
  duplicate_count?: number;
  related_recommendation_ids?: string[];
  actions?: InboxAction[];
  presentation?: WorkflowPresentation;
  workflow_stage?: "observing" | "needs_confirmation" | "ready_to_draft";
}

export interface ObservingWorkflowInboxItem {
  id: string;
  title: string;
  topic: string;
  count: number;
  status: "observing";
  message: string;
  actions: InboxAction[];
}

function shellQuote(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

function recommendationActions(item: InboxItem): InboxAction[] {
  const actions: InboxAction[] = [];
  const needsReview = item.presentation_confidence === "low" || item.presentation?.presentationConfidence === "low" || item.title === "重复任务工作流";
  if (item.status === "observing") {
    const topic = topicForObservingItem(item);
    actions.push({
      action: "build-skill",
      label: "手动沉淀",
      command: companionCommand(`build-skill --last --topic ${shellQuote(topic)} --json`),
      description: "围绕这个主题从最近上下文生成可编辑六段式模板。"
    });
  } else {
    actions.push({
      action: "build-skill",
      label: needsReview ? "查看模板" : "查看并确认",
      command: companionCommand(`build-skill --recommendation ${item.id} --json`),
      description: "查看系统整理的六段式模板，确认或修改后再生成 SKILL.md 草稿。"
    });
  }
  actions.push(
    {
      action: "dismiss",
      label: "忽略本次",
      command: companionCommand(`dismiss ${item.id} --json`),
      description: "暂时不处理这条推荐，后续仍可重新出现。"
    },
    {
      action: "ignore",
      label: "14 天内不再提示",
      command: companionCommand(`ignore ${item.id} --json`),
      description: "暂时屏蔽此类重复任务。"
    }
  );
  return actions;
}

function topicForObservingItem(item: Pick<InboxItem, "title" | "task_type">): string {
  const cleaned = item.title
    .replace(/相关任务$/, "")
    .replace(/工作流$/, "")
    .replace(/^重复任务$/, "")
    .trim();
  return cleaned || item.task_type.replace(/\./g, " ");
}

function workflowStage(item: InboxItem): "observing" | "needs_confirmation" | "ready_to_draft" {
  if (item.status === "observing") return "observing";
  const needsReview = item.presentation_confidence === "low"
    || item.presentation?.presentationConfidence === "low"
    || item.presentation?.inputConfidence === "low";
  return needsReview ? "needs_confirmation" : "ready_to_draft";
}

function readableUncertaintyReasons(reasons: string[] | undefined): string[] {
  const map: Record<string, string> = {
    title_fallback: "标题还不够具体",
    empty_input_requirements: "稳定输入材料还没识别出来",
    low_confidence_triggers: "触发场景还不够稳定",
    output_sections_too_short: "输出章节还不够完整",
    low_reusability_score: "复用性证据还不够强",
    output_sections_fallback: "输出章节还比较通用",
    missing_examples: "还缺少真实示例",
    needs_user_confirmation: "需要用户先确认用途和触发场景"
  };
  return [...new Set((reasons ?? []).map((reason) => map[reason]).filter(Boolean))];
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

function parsePattern(item: InboxItem): CommonWorkflowPattern {
  if (!item.common_pattern_json) return defaultPattern(item.task_type);
  try {
    return JSON.parse(item.common_pattern_json) as CommonWorkflowPattern;
  } catch {
    return defaultPattern(item.task_type);
  }
}

function promptsForCluster(database: Database, clusterId: string): string[] {
  return database.query<{ session_ref: string | null; task_summary: string | null; input_summary: string | null; output_summary: string | null }>(`
    SELECT session_ref, task_summary, input_summary, output_summary
    FROM task_samples
    WHERE cluster_id = ${sqlQuote(clusterId)}
  `).map((row) => [row.session_ref, row.task_summary, row.input_summary, row.output_summary].filter(Boolean).join("\n")).filter(Boolean);
}

function attachPresentation(database: Database, item: InboxItem): InboxItem {
  const pattern = parsePattern(item);
  const taskType = `${pattern.task_type.category}.${pattern.task_type.subtype}`;
  const withPresentation = {
    ...item,
    presentation: buildWorkflowPresentation({
      taskType,
      commonPattern: pattern,
      prompts: promptsForCluster(database, item.cluster_id),
      reusabilityScore: item.reusability_score
    })
  };
  return {
    ...withPresentation,
    workflow_stage: workflowStage(withPresentation)
  };
}

export function listInbox(database: Database, includeObserving = false): InboxItem[] {
  const statuses = includeObserving ? "'pending','observing','drafted'" : "'pending','drafted'";
  const rows = database.query<InboxItem>(`
    SELECT r.*, c.agent, c.workspace_hash, c.task_type, c.common_pattern_json, c.reusability_score, c.ignored_until
    FROM recommendations r
    JOIN task_clusters c ON c.id = r.cluster_id
    WHERE r.status IN (${statuses})
      AND (c.ignored_until IS NULL OR c.ignored_until <= ${sqlQuote(new Date().toISOString())})
    ORDER BY CASE r.priority WHEN 'high' THEN 0 ELSE 1 END, r.created_at DESC
  `);
  const grouped = new Map<string, InboxItem>();
  for (const row of rows) {
    const key = row.title;
    const existing = grouped.get(key);
    if (!existing) {
      grouped.set(key, { ...row, duplicate_count: 1, related_recommendation_ids: [row.id] });
      continue;
    }
    existing.raw_count += Number(row.raw_count);
    existing.high_quality_count += Number(row.high_quality_count);
    existing.duplicate_count = (existing.duplicate_count ?? 1) + 1;
    existing.related_recommendation_ids = [...(existing.related_recommendation_ids ?? [existing.id]), row.id];
    if (existing.priority !== "high" && row.priority === "high") {
      existing.priority = "high";
      existing.status = row.status;
      existing.reason = row.reason;
    }
    if (new Date(row.created_at).getTime() > new Date(existing.created_at).getTime()) {
      existing.updated_at = row.updated_at;
    }
  }
  return [...grouped.values()].map((item) => attachPresentation(database, { ...item, actions: recommendationActions(item) })).sort((a, b) => {
    if (a.priority !== b.priority) return a.priority === "high" ? -1 : 1;
    return new Date(b.created_at).getTime() - new Date(a.created_at).getTime();
  });
}

function observingWorkflowItem(item: InboxItem): ObservingWorkflowInboxItem {
  const topic = topicForObservingItem(item);
  const remaining = Math.max(1, 3 - Number(item.raw_count));
  return {
    id: item.id,
    title: item.title,
    topic,
    count: Number(item.raw_count),
    status: "observing",
    message: `最近出现 ${item.raw_count} 次，还需要 ${remaining} 次类似任务，或你可以现在手动沉淀。`,
    actions: recommendationActions(item)
  };
}

export function listInboxWithConfirmations(database: Database, includeObserving = false): { recommendations: InboxItem[]; observing_workflows: ObservingWorkflowInboxItem[]; observing_count: number } {
  const allRecommendations = listInbox(database, includeObserving);
  const observingWorkflows = includeObserving
    ? allRecommendations.filter((item) => item.status === "observing").map(observingWorkflowItem)
    : [];
  return {
    recommendations: allRecommendations.filter((item) => item.status !== "observing"),
    observing_workflows: observingWorkflows,
    observing_count: includeObserving ? 0 : listInbox(database, true).filter((item) => item.status === "observing").length
  };
}
