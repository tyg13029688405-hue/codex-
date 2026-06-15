import { randomUUID } from "node:crypto";
import { Database, sqlQuote } from "./db";

interface ClusterRow {
  id: string;
  task_type: string;
  common_pattern_json: string | null;
  ignored_until: string | null;
}

interface SampleRow {
  id: string;
  completion_confidence: string;
  occurred_at: string;
  task_summary: string | null;
  input_summary: string | null;
  output_summary: string | null;
  constraints_json: string | null;
  session_ref: string | null;
}

export interface WorkflowConfirmationItem {
  id: string;
  cluster_id: string;
  title: string;
  raw_count_7d: number;
  active_days_7d: number;
  keywords: string[];
  stable_signals: string[];
  suggested_workflow_purpose: string;
  suggested_trigger_scenario: string;
  suggested_input_requirements: string[];
  suggested_output_format: string;
  suggested_non_goals: string;
  confirmation_status: string;
  created_at: string;
  updated_at: string;
}

const stopwords = new Set([
  "task", "producing", "uses", "input", "outputs", "unknown", "other", "markdown",
  "sections", "with", "as", "the", "and", "or", "no", "stable", "dependency",
  "format", "context", "uses", "outputs", "一个", "这个", "需要", "建议"
]);

const phraseKeywords = [
  "论文", "章节", "舞段分析", "脚注", "论文语气", "草稿", "文化融合",
  "学术表达", "结构", "重组", "整合", "口语化", "舞美", "调度", "造型"
];

function isUserFacingKeyword(value: string): boolean {
  const normalized = value.trim();
  if (!normalized) return false;
  if (normalized.includes("_")) return false;
  if (/^(unknown|other|markdown|sections|input|output|outputs|uses)$/i.test(normalized)) return false;
  return true;
}

function dayKey(iso: string): string {
  return iso.slice(0, 10);
}

function topKeywords(samples: SampleRow[]): string[] {
  const counts = new Map<string, number>();
  const text = samples.map((s) => [s.task_summary, s.input_summary, s.output_summary, s.session_ref].filter(Boolean).join(" ")).join(" ");
  for (const phrase of phraseKeywords) {
    const matches = text.match(new RegExp(phrase, "g"))?.length ?? 0;
    if (matches > 0) counts.set(phrase, (counts.get(phrase) ?? 0) + matches);
  }
  for (const token of text.split(/[^A-Za-z0-9_\u4e00-\u9fa5]+/).filter(Boolean)) {
    const normalized = token.trim();
    if (normalized.length < 2 || stopwords.has(normalized.toLowerCase())) continue;
    if (!isUserFacingKeyword(normalized)) continue;
    counts.set(normalized, (counts.get(normalized) ?? 0) + 1);
  }
  return [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([k]) => k);
}

function stableSignals(samples: SampleRow[]): string[] {
  const constraints = new Map<string, number>();
  for (const sample of samples) {
    for (const item of sample.constraints_json ? JSON.parse(sample.constraints_json) as string[] : []) {
      constraints.set(item, (constraints.get(item) ?? 0) + 1);
    }
  }
  const signals = [...constraints.entries()]
    .filter(([, count]) => count >= Math.max(2, Math.ceil(samples.length / 2)))
    .map(([name]) => readableConstraint(name));
  if (samples.some((s) => (s.output_summary ?? "").includes("markdown"))) signals.unshift("多次要求章节化输出");
  return [...new Set(signals)].slice(0, 6);
}

function readableConstraint(name: string): string {
  const map: Record<string, string> = {
    use_academic_tone: "多次要求调整为论文语气",
    restructure_sections: "多次要求调整章节结构",
    add_footnotes: "多次提到脚注补充",
    centralize_analysis_section: "多次要求集中分析板块",
    unknown: "输出要求较稳定"
  };
  return map[name] ?? name.replaceAll("_", " ");
}

function keywordOverlap(samples: SampleRow[]): number {
  if (samples.length < 2) return 0;
  const sets = samples.map((s) => new Set(topKeywords([s]).map((k) => k.toLowerCase())));
  let total = 0;
  let pairs = 0;
  for (let i = 0; i < sets.length; i += 1) {
    for (let j = i + 1; j < sets.length; j += 1) {
      const union = new Set([...sets[i], ...sets[j]]);
      const intersect = [...sets[i]].filter((item) => sets[j].has(item)).length;
      total += union.size === 0 ? 0 : intersect / union.size;
      pairs += 1;
    }
  }
  return pairs === 0 ? 0 : total / pairs;
}

function isFallbackTask(taskType: string): boolean {
  return taskType === "unknown.other" || taskType.endsWith(".general_review") || taskType.includes(".general_");
}

function suggestions(keywords: string[], signals: string[]): Pick<WorkflowConfirmationItem, "suggested_workflow_purpose" | "suggested_trigger_scenario" | "suggested_input_requirements" | "suggested_output_format" | "suggested_non_goals"> {
  const joined = keywords.join("、");
  const paperLike = keywords.some((k) => ["论文", "章节", "舞段分析", "脚注", "论文语气", "草稿"].includes(k));
  if (paperLike) {
    return {
      suggested_workflow_purpose: "论文结构优化与学术表达修改",
      suggested_trigger_scenario: "当用户要求优化论文结构、调整章节、改成论文语气、补充脚注或整理舞段分析时使用。",
      suggested_input_requirements: ["论文草稿", "章节结构", "修改要求", "导师反馈或需要重点分析的段落"],
      suggested_output_format: "输出结构调整建议、章节重组方案、学术表达修改建议和脚注补充方向。",
      suggested_non_goals: "不适用于生成完整论文、替代学术研究、编造引用或处理非学术写作任务。"
    };
  }
  return {
    suggested_workflow_purpose: `围绕「${joined || "重复任务"}」的工作流整理`,
    suggested_trigger_scenario: `当用户多次提出与 ${joined || "这些关键词"} 相关、且输出要求相似的任务时使用。`,
    suggested_input_requirements: ["任务背景", "原始材料", "修改要求或目标"],
    suggested_output_format: signals.length > 0 ? `围绕${signals.join("、")}输出可执行建议。` : "输出结构化建议、处理步骤和需要用户核对的事项。",
    suggested_non_goals: "不适用于目标不清晰、缺少输入材料或一次性探索任务。"
  };
}

export function refreshWorkflowConfirmationQueue(database: Database): WorkflowConfirmationItem[] {
  void database;
  return [];
}

export function listWorkflowConfirmationItems(database: Database): WorkflowConfirmationItem[] {
  return database.query<any>("SELECT * FROM workflow_confirmation_queue WHERE confirmation_status = 'pending' ORDER BY created_at DESC")
    .map((row) => ({
      id: row.id,
      cluster_id: row.cluster_id,
      title: "发现一个可能适合沉淀的重复工作流",
      raw_count_7d: Number(row.raw_count_7d),
      active_days_7d: Number(row.active_days_7d),
      keywords: JSON.parse(row.keywords_json ?? "[]"),
      stable_signals: JSON.parse(row.stable_signals_json ?? "[]"),
      suggested_workflow_purpose: row.suggested_workflow_purpose,
      suggested_trigger_scenario: row.suggested_trigger_scenario,
      suggested_input_requirements: JSON.parse(row.suggested_input_requirements_json ?? "[]"),
      suggested_output_format: row.suggested_output_format,
      suggested_non_goals: row.suggested_non_goals,
      confirmation_status: row.confirmation_status,
      created_at: row.created_at,
      updated_at: row.updated_at
    }));
}
