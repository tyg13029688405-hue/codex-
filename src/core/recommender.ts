import { randomUUID } from "node:crypto";
import { Database, sqlQuote } from "./db";
import { buildWorkflowPresentation, ConstraintStat, titleForWorkflow } from "./workflow-presentation";
import { CommonWorkflowPattern } from "./workflow-pattern";
import { Recommendation } from "../types";

interface ClusterRow {
  id: string;
  agent: string;
  workspace_hash: string;
  task_type: string;
  label: string | null;
  reusability_score: number | null;
  avg_structure_similarity: number | null;
  ignored_until: string | null;
  common_pattern_json: string | null;
}

interface SampleRow {
  id: string;
  completion_confidence: string;
  quality_score: number;
  occurred_at: string;
  session_ref?: string | null;
  task_summary?: string | null;
  input_summary?: string | null;
  output_summary?: string | null;
  constraints_json?: string | null;
}

interface ExistingRecommendation {
  id: string;
  status: Recommendation["status"];
  priority: Recommendation["priority"];
  reason: string;
  raw_count: number;
  high_quality_count: number;
}

function dayKey(iso: string): string {
  return iso.slice(0, 10);
}

function hoursBetween(a: string, b: string): number {
  return Math.abs(new Date(a).getTime() - new Date(b).getTime()) / 36e5;
}

function hasPairAtLeastFourHours(samples: SampleRow[]): boolean {
  for (let i = 0; i < samples.length; i += 1) {
    for (let j = i + 1; j < samples.length; j += 1) {
      if (hoursBetween(samples[i].occurred_at, samples[j].occurred_at) >= 4) return true;
    }
  }
  return false;
}

function isBroadTask(taskType: string): boolean {
  return ["broad_coding", "general", "unknown", "unknown.other"].includes(taskType) || taskType.includes(".general_");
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

function parsePattern(cluster: ClusterRow): CommonWorkflowPattern {
  if (!cluster.common_pattern_json) return defaultPattern(cluster.task_type);
  try {
    return JSON.parse(cluster.common_pattern_json) as CommonWorkflowPattern;
  } catch {
    return defaultPattern(cluster.task_type);
  }
}

function constraintStats(samples: SampleRow[]): ConstraintStat[] {
  const counts = new Map<string, number>();
  for (const sample of samples) {
    let constraints: string[] = [];
    try {
      constraints = JSON.parse(sample.constraints_json ?? "[]") as string[];
    } catch {
      constraints = [];
    }
    for (const constraint of new Set(constraints)) counts.set(constraint, (counts.get(constraint) ?? 0) + 1);
  }
  const total = Math.max(1, samples.length);
  return [...counts.entries()].map(([name, count]) => ({ name, count, coverage: count / total }));
}

function promptsForSamples(samples: SampleRow[]): string[] {
  return samples.map((sample) => [sample.session_ref, sample.task_summary, sample.input_summary, sample.output_summary].filter(Boolean).join("\n")).filter(Boolean);
}

export function refreshRecommendations(database: Database): Recommendation[] {
  const now = new Date();
  const nowIso = now.toISOString();
  const sevenDaysAgo = new Date(now.getTime() - 7 * 864e5).toISOString();
  const oneDayAgo = new Date(now.getTime() - 864e5).toISOString();
  const created: Recommendation[] = [];

  const clusters = database.query<ClusterRow>("SELECT * FROM task_clusters");
  for (const cluster of clusters) {
    const existing = database.get<{ id: string }>(
      `SELECT id FROM recommendations WHERE cluster_id = ${sqlQuote(cluster.id)} AND status IN ('pending','observing','drafted','installed') LIMIT 1`
    );
    if (existing) continue;

    const ignoredUntil = cluster.ignored_until ? new Date(cluster.ignored_until) : null;
    const inIgnoreWindow = ignoredUntil ? ignoredUntil.getTime() > now.getTime() : false;
    const samples = database.query<SampleRow>(
      `SELECT id, completion_confidence, quality_score, occurred_at, session_ref, task_summary, input_summary, output_summary, constraints_json FROM task_samples WHERE cluster_id = ${sqlQuote(cluster.id)} AND occurred_at >= ${sqlQuote(sevenDaysAgo)} ORDER BY occurred_at ASC`
    );
    const rawCount = samples.length;
    const goodConfidence = samples.filter((sample) => sample.completion_confidence !== "low").length;
    const highQuality = samples.filter((sample) => Number(sample.quality_score) >= 0.7).length;
    const days = new Set(samples.map((sample) => dayKey(sample.occurred_at))).size;
    const pairSpaced = hasPairAtLeastFourHours(samples);
    const overrideIgnored = inIgnoreWindow && rawCount >= 6 && goodConfidence >= 2 && highQuality >= 2;

    if (inIgnoreWindow && !overrideIgnored) continue;

    let shouldCreate = false;
    let priority: "high" | "low" = "high";
    let recommendationStatus: Recommendation["status"] = "pending";
    let reason = "";

    const reusable = Number(cluster.reusability_score ?? 0) >= 0.7;
    const structurallyStable = Number(cluster.avg_structure_similarity ?? 0) >= 0.55 || rawCount === 1;
    const broadTask = isBroadTask(cluster.task_type);

    if (rawCount >= 3 && days >= 2 && goodConfidence >= 2 && highQuality >= 2 && broadTask) {
      shouldCreate = true;
      priority = "low";
      recommendationStatus = "pending";
      reason = "已多次出现相似任务，但用途、输入或输出还需要用户确认后再沉淀。";
    } else if (rawCount >= 3 && days >= 2 && pairSpaced && goodConfidence >= 2 && highQuality >= 2 && reusable && structurallyStable) {
      shouldCreate = true;
      priority = "high";
      recommendationStatus = "pending";
      reason = overrideIgnored
        ? `你此前选择暂不提示此类任务。但过去 7 天内这类任务又出现了 ${rawCount} 次，明显超过推荐阈值。`
        : "高频出现、任务结构相似、交互质量稳定，适合沉淀成可复用工作流。";
    } else {
      const oneDaySamples = samples.filter((sample) => sample.occurred_at >= oneDayAgo);
      if (oneDaySamples.length >= 3) {
        shouldCreate = reusable;
        priority = "low";
        recommendationStatus = "observing";
        reason = "24 小时内短期密集重复，但稳定性证据还不够，建议先观察。";
      }
    }

    if (!shouldCreate) continue;

    const pattern = parsePattern(cluster);
    const taskType = `${pattern.task_type.category}.${pattern.task_type.subtype}`;
    const presentation = buildWorkflowPresentation({
      taskType,
      commonPattern: pattern,
      prompts: promptsForSamples(samples),
      constraintStats: constraintStats(samples),
      reusabilityScore: cluster.reusability_score
    });
    const title = presentation.title ?? cluster.label ?? titleForWorkflow(cluster.task_type);
    const existingSameTitle = database.get<ExistingRecommendation>(`
      SELECT id, status, priority, reason, raw_count, high_quality_count
      FROM recommendations
      WHERE title = ${sqlQuote(title)}
        AND status IN ('pending','observing','drafted','installed')
      ORDER BY CASE priority WHEN 'high' THEN 0 ELSE 1 END, created_at ASC
      LIMIT 1
    `);

    if (existingSameTitle) {
      const nextPriority = existingSameTitle.priority === "high" || priority === "high" ? "high" : "low";
      const nextStatus = existingSameTitle.status === "observing" && priority === "high" ? "pending" : existingSameTitle.status;
      const nextReason = nextPriority === "high" && priority === "high" ? reason : existingSameTitle.reason;
      database.exec(`
        UPDATE recommendations
        SET priority = ${sqlQuote(nextPriority)},
            status = ${sqlQuote(nextStatus)},
            reason = ${sqlQuote(nextReason)},
            raw_count = raw_count + ${sqlQuote(rawCount)},
            high_quality_count = high_quality_count + ${sqlQuote(highQuality)},
            updated_at = ${sqlQuote(nowIso)}
        WHERE id = ${sqlQuote(existingSameTitle.id)};
      `);
      continue;
    }

    const recommendation: Recommendation = {
      id: randomUUID(),
      cluster_id: cluster.id,
      title,
      status: recommendationStatus,
      priority,
      reason,
      raw_count: rawCount,
      high_quality_count: highQuality,
      window_start: sevenDaysAgo,
      window_end: nowIso,
      created_at: nowIso,
      updated_at: nowIso
    };

    database.exec(`
      INSERT INTO recommendations (id, cluster_id, title, status, priority, reason, presentation_confidence, confirmation_issues_json, sample_summary_json, raw_count, high_quality_count, window_start, window_end, created_at, updated_at)
      VALUES (${[
        recommendation.id,
        recommendation.cluster_id,
        recommendation.title,
        recommendation.status,
        recommendation.priority,
        recommendation.reason,
        presentation.presentationConfidence,
        JSON.stringify(presentation.blockingIssues),
        JSON.stringify(presentation.sampleSummary),
        recommendation.raw_count,
        recommendation.high_quality_count,
        recommendation.window_start,
        recommendation.window_end,
        recommendation.created_at,
        recommendation.updated_at
      ].map(sqlQuote).join(", ")});
    `);
    created.push(recommendation);
  }

  return created;
}
