import { randomUUID } from "node:crypto";
import { TaskLabels, TaskSample } from "../types";
import { Database, sqlQuote } from "./db";

interface AnchorRow {
  anchor_id: string;
  source_task_sample_id: string;
  thread_id: string;
  workspace_hash: string | null;
  task_labels_json: string;
  summaries_json: string;
  constraints_json: string;
  created_at: string;
  expires_at: string;
  status: string;
}

interface AnchorCandidate {
  row: AnchorRow;
  confidence: number;
  resolution: "resolved" | "ambiguous" | "none";
  reason: string;
}

const strongReferencePhrases = [
  "按照以上要求", "按以上要求", "按照上面的要求", "按刚才", "按刚才的格式",
  "按前面的要求", "同样格式", "保持同样格式", "照这个格式", "照上面的格式",
  "same format", "continue", "as above", "follow the previous requirements",
  "based on the above", "use the same format", "keep the same structure"
];

const weakReferencePhrases = [
  "继续", "继续处理", "继续分析", "继续写", "下一段", "再来一段",
  "这个也处理一下", "继续这个", "还有这个"
];

const newTaskPhrases = [
  "另外", "换个任务", "现在帮我", "不按上面", "重新开始", "新的要求",
  "new task", "ignore previous", "start over"
];

const roleWords = ["你是", "扮演", "作为", "你的角色", "act as", "you are", "role"];
const goalWords = ["目标是", "任务是", "你需要", "请完成", "我要你", "objective", "goal", "task", "you need to"];
const outputWords = ["输出格式", "请按以下格式", "结构如下", "返回格式", "用表格", "用 markdown", "json", "format", "output format", "return as", "same format"];
const stepWords = ["步骤", "流程", "然后", "最后", "第一步", "第二步", "step", "steps", "process", "workflow"];
const criteriaWords = ["标准", "要求", "注意", "必须", "不要", "禁止", "只关注", "评分", "评价维度", "criteria", "requirements", "must", "do not", "only focus"];
const exampleWords = ["示例", "例子", "例如", "输入", "输出", "example", "for example", "input", "output"];

function includesAny(text: string, words: string[]): boolean {
  return words.some((word) => text.includes(word.toLowerCase()));
}

function clamp(value: number): number {
  return Math.max(0, Math.min(1, Number(value.toFixed(3))));
}

function chineseCharCount(text: string): number {
  return (text.match(/[\u4e00-\u9fa5]/g) ?? []).length;
}

function englishWordCount(text: string): number {
  return (text.match(/[A-Za-z]+/g) ?? []).length;
}

function estimatedTokens(text: string): number {
  return Math.ceil(chineseCharCount(text) * 0.8 + englishWordCount(text) * 1.2);
}

function rawPrompt(sample: TaskSample): string {
  return sample.raw_prompt || sample.session_ref || [sample.task_summary, sample.input_summary, sample.output_summary].filter(Boolean).join(" ");
}

function structureHitCount(text: string): number {
  const lower = text.toLowerCase();
  return [
    includesAny(lower, roleWords),
    includesAny(lower, goalWords),
    includesAny(lower, outputWords),
    includesAny(lower, stepWords),
    includesAny(lower, criteriaWords),
    includesAny(lower, exampleWords)
  ].filter(Boolean).length;
}

export function isWorkflowAnchorPrompt(sample: TaskSample): boolean {
  const text = rawPrompt(sample);
  const lengthOk = chineseCharCount(text) >= 300 || englishWordCount(text) >= 180 || estimatedTokens(text) >= 250;
  return lengthOk && structureHitCount(text) >= 3;
}

function hasStrongReference(sample: TaskSample): boolean {
  return includesAny(rawPrompt(sample).toLowerCase(), strongReferencePhrases);
}

function hasReference(sample: TaskSample): boolean {
  const text = rawPrompt(sample).toLowerCase();
  return includesAny(text, strongReferencePhrases) || includesAny(text, weakReferencePhrases);
}

function hasNewTaskSignal(sample: TaskSample): boolean {
  return includesAny(rawPrompt(sample).toLowerCase(), newTaskPhrases);
}

function isLowInformationPrompt(sample: TaskSample): boolean {
  const text = rawPrompt(sample);
  const label = sample.task_labels?.task_type;
  const goal = sample.task_labels?.output_goal;
  const hasSpecificTask = Boolean(label && !(label.category === "unknown" || label.subtype.startsWith("general_")));
  const hasSpecificGoal = Boolean(goal && goal.category !== "unknown");
  return chineseCharCount(text) <= 80 || englishWordCount(text) <= 30 || (!hasSpecificTask && !hasSpecificGoal && !isWorkflowAnchorPrompt(sample));
}

function parseAnchor(row: AnchorRow): { labels: TaskLabels; summaries: Pick<TaskSample, "task_summary" | "input_summary" | "output_summary">; constraints: string[] } {
  return {
    labels: JSON.parse(row.task_labels_json),
    summaries: JSON.parse(row.summaries_json),
    constraints: JSON.parse(row.constraints_json)
  };
}

function hasOutputConfirmation(sample: TaskSample, row: AnchorRow): boolean {
  const anchor = parseAnchor(row);
  const currentFormats = new Set((sample.task_labels?.output_formats ?? []).map((item) => `${item.category}.${item.subtype}`));
  const anchorFormats = anchor.labels.output_formats
    .map((item) => `${item.category}.${item.subtype}`)
    .filter((item) => item !== "markdown.markdown_bullets" && item !== "markdown.markdown_sections");
  const formatOverlap = anchorFormats.some((item) => currentFormats.has(item));
  const constraints = new Set(sample.constraints ?? []);
  const genericConstraints = new Set(["use_markdown", "follow_existing_style", "unknown"]);
  const constraintOverlap = anchor.constraints
    .filter((item) => !genericConstraints.has(item))
    .some((item) => constraints.has(item));
  return formatOverlap || constraintOverlap;
}

function candidateAnchors(database: Database, sample: TaskSample): AnchorRow[] {
  const at = new Date(sample.occurred_at).toISOString();
  return database.query<AnchorRow>(`
    SELECT * FROM workflow_anchors
    WHERE status = 'active'
      AND created_at <= ${sqlQuote(at)}
      AND expires_at >= ${sqlQuote(at)}
      AND (thread_id = ${sqlQuote(sample.thread_id)} OR workspace_hash = ${sqlQuote(sample.workspace_hash)})
    ORDER BY created_at DESC
  `);
}

function scoreCandidate(sample: TaskSample, row: AnchorRow, candidatesCount: number): AnchorCandidate {
  const sameThread = row.thread_id === sample.thread_id;
  const sameWorkspace = row.workspace_hash === sample.workspace_hash;
  const diffHours = Math.abs(new Date(sample.occurred_at).getTime() - new Date(row.created_at).getTime()) / 36e5;
  let score = 0.6;
  if (sameThread) score += 0.2;
  if (diffHours <= 2) score += 0.1;
  if (hasStrongReference(sample)) score += 0.1;
  if (sameWorkspace) score += 0.1;
  if (hasNewTaskSignal(sample)) score -= 0.3;
  if (diffHours > 12) score -= 0.3;
  if (candidatesCount > 1) score -= 0.2;
  return {
    row,
    confidence: clamp(score),
    resolution: "resolved",
    reason: hasReference(sample) ? "reference_phrase_in_anchor_scope" : "low_information_prompt_in_anchor_scope"
  };
}

function resolveAnchor(database: Database, sample: TaskSample): AnchorCandidate | null {
  if (isWorkflowAnchorPrompt(sample)) return null;
  if (hasNewTaskSignal(sample)) return null;
  if (!hasReference(sample) && !isLowInformationPrompt(sample)) return null;
  const candidates = candidateAnchors(database, sample);
  if (candidates.length === 0) return null;
  const scored = candidates
    .map((row) => scoreCandidate(sample, row, candidates.length))
    .sort((a, b) => b.confidence - a.confidence || new Date(b.row.created_at).getTime() - new Date(a.row.created_at).getTime());
  const [best, second] = scored;
  if (second && Math.abs(best.confidence - second.confidence) < 0.15 && !hasStrongReference(sample)) {
    return { ...best, confidence: clamp(best.confidence - 0.1), resolution: "ambiguous" };
  }
  return best;
}

export function applyWorkflowAnchorInheritance(database: Database, sample: TaskSample): TaskSample {
  const candidate = resolveAnchor(database, sample);
  if (!candidate) {
    return {
      ...sample,
      is_workflow_anchor: isWorkflowAnchorPrompt(sample),
      is_anchor_followup: false,
      is_possible_anchor_followup: false,
      workflow_anchor_id: null,
      candidate_anchor_id: null,
      inherited_from_anchor: false,
      inheritance_confidence: null,
      anchor_resolution: "none",
      anchor_followup_reason: null
    };
  }
  if (candidate.resolution === "ambiguous") {
    return {
      ...sample,
      is_workflow_anchor: false,
      is_anchor_followup: false,
      is_possible_anchor_followup: true,
      workflow_anchor_id: null,
      candidate_anchor_id: candidate.row.anchor_id,
      inherited_from_anchor: false,
      inheritance_confidence: Math.min(candidate.confidence, 0.65),
      anchor_resolution: "ambiguous",
      anchor_followup_reason: "multiple_candidate_workflows"
    };
  }
  const confirmedByReference = hasStrongReference(sample);
  const confirmedByOutput = hasOutputConfirmation(sample, candidate.row);
  if (candidate.confidence >= 0.75 && (confirmedByReference || confirmedByOutput)) {
    const anchor = parseAnchor(candidate.row);
    return {
      ...sample,
      task_type: `${anchor.labels.task_type.category}.${anchor.labels.task_type.subtype}`,
      task_labels: anchor.labels,
      task_summary: anchor.summaries.task_summary,
      input_summary: anchor.summaries.input_summary,
      output_summary: anchor.summaries.output_summary,
      constraints: anchor.constraints,
      is_workflow_anchor: false,
      is_anchor_followup: true,
      is_possible_anchor_followup: false,
      workflow_anchor_id: candidate.row.anchor_id,
      candidate_anchor_id: null,
      inherited_from_anchor: true,
      inheritance_confidence: candidate.confidence,
      anchor_resolution: "resolved",
      anchor_followup_reason: candidate.reason
    };
  }
  if (candidate.confidence >= 0.5) {
    const possibleConfidence = confirmedByReference || confirmedByOutput ? candidate.confidence : Math.min(candidate.confidence, 0.65);
    return {
      ...sample,
      is_workflow_anchor: false,
      is_anchor_followup: false,
      is_possible_anchor_followup: true,
      workflow_anchor_id: null,
      candidate_anchor_id: candidate.row.anchor_id,
      inherited_from_anchor: false,
      inheritance_confidence: possibleConfidence,
      anchor_resolution: "resolved",
      anchor_followup_reason: candidate.reason
    };
  }
  return {
    ...sample,
    is_workflow_anchor: false,
    is_anchor_followup: false,
    is_possible_anchor_followup: false,
    workflow_anchor_id: null,
    candidate_anchor_id: null,
    inherited_from_anchor: false,
    inheritance_confidence: candidate.confidence,
    anchor_resolution: "none",
    anchor_followup_reason: null
  };
}

export function insertWorkflowAnchor(database: Database, sample: TaskSample): string | null {
  if (!sample.is_workflow_anchor || !sample.task_labels) return null;
  const anchorId = sample.workflow_anchor_id ?? `anchor_${randomUUID()}`;
  const createdAt = sample.occurred_at;
  const expiresAt = new Date(new Date(createdAt).getTime() + 24 * 36e5).toISOString();
  database.exec(`
    INSERT OR REPLACE INTO workflow_anchors (
      anchor_id, source_task_sample_id, thread_id, workspace_hash, task_labels_json,
      summaries_json, constraints_json, created_at, expires_at, status
    ) VALUES (${[
      anchorId,
      sample.id,
      sample.thread_id,
      sample.workspace_hash,
      JSON.stringify(sample.task_labels),
      JSON.stringify({
        task_summary: sample.task_summary,
        input_summary: sample.input_summary,
        output_summary: sample.output_summary
      }),
      JSON.stringify(sample.constraints ?? []),
      createdAt,
      expiresAt,
      "active"
    ].map(sqlQuote).join(", ")});
  `);
  return anchorId;
}
