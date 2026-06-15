import fs from "node:fs";
import { randomUUID } from "node:crypto";
import { findCodexRolloutFiles, parseCodexRollout } from "../adapters/codex";
import { TaskSample } from "../types";
import { loadConfig } from "./config";
import { Database, sqlQuote } from "./db";
import { insertSample, refreshClusters } from "./scanner";
import { isCompleteTaskText, isSkillSenseNoiseText } from "./workflow-noise";
import { refreshRecommendations } from "./recommender";

export interface ObservingWorkflow {
  id: string;
  topic: string;
  title: string;
  count: number;
  status: "observing";
  message: string;
}

export interface ObserveCurrentResult {
  status: "ok";
  observed_tasks: number;
  inserted_samples: number;
  updated_clusters: number;
  observing_workflows: ObservingWorkflow[];
}

export function isRealTaskTurn(text: string): boolean {
  return isCompleteTaskText(text) && !isSkillSenseNoiseText(text);
}

function newestFile(files: string[]): string | null {
  return files
    .map((file) => {
      try {
        return { file, mtime: fs.statSync(file).mtimeMs };
      } catch {
        return { file, mtime: 0 };
      }
    })
    .sort((a, b) => b.mtime - a.mtime)[0]?.file ?? null;
}

function inferTopic(samples: TaskSample[], fallbackTitle: string | null | undefined): string {
  const text = samples.map((sample) => sample.raw_prompt ?? "").join("\n");
  const genericTerms = new Set(["帮我", "需要", "这个", "任务", "内容", "输出", "生成", "处理", "分析", "优化", "修改", "建议", "要求", "重点"]);
  const counts = new Map<string, number>();
  const cleanTopicTerm = (term: string): string => term
    .replace(/^(帮我|请帮我|请|做|进行|完成|处理|优化|生成|分析|总结)+/, "")
    .replace(/^(一下|一次)/, "")
    .trim();
  for (let len = 2; len <= 6; len += 1) {
    for (let index = 0; index <= text.length - len; index += 1) {
      const term = cleanTopicTerm(text.slice(index, index + len).trim());
      if (!/^[\u4e00-\u9fa5]+$/.test(term)) continue;
      if (term.length < 2) continue;
      if (genericTerms.has(term)) continue;
      counts.set(term, (counts.get(term) ?? 0) + 1);
    }
  }
  const taskPhraseBonus = (term: string): number => (
    /(修改|优化|审查|评分|翻译|总结|分析|校阅|打分|重构|排查|设计|规划)$/.test(term) && term.length >= 3
      ? 25
      : 0
  );
  const best = [...counts.entries()]
    .filter(([, count]) => count >= Math.max(2, samples.length))
    .sort((a, b) => (b[1] * 10 + taskPhraseBonus(b[0]) + b[0].length) - (a[1] * 10 + taskPhraseBonus(a[0]) + a[0].length))[0]?.[0];
  if (best) return best;
  const cleaned = (fallbackTitle ?? "")
    .replace(/工作流|相关任务|重复任务/g, "")
    .replace(/^(帮我|请帮我|请|做|进行|完成|处理|优化|生成|分析|总结)+/, "")
    .trim();
  return cleaned || "重复任务";
}

function activeRecommendation(database: Database, clusterId: string): { id: string; status: string } | null {
  return database.get<{ id: string; status: string }>(`
    SELECT id, status
    FROM recommendations
    WHERE cluster_id = ${sqlQuote(clusterId)}
      AND status IN ('pending','observing','drafted','installed')
    LIMIT 1
  `);
}

function upsertObservingRecommendation(database: Database, clusterId: string, topic: string, count: number): ObservingWorkflow | null {
  if (count < 2) return null;
  const existing = activeRecommendation(database, clusterId);
  if (existing && existing.status !== "observing") return null;
  const now = new Date().toISOString();
  const title = `${topic}相关任务`;
  const message = count >= 3
    ? `已观察到 ${count} 次相似任务，但稳定性还不够，建议继续观察或手动沉淀。`
    : `已观察到 ${count} 次相似任务，还需要更多样本确认是否适合沉淀。`;
  if (existing) {
    database.exec(`
      UPDATE recommendations
      SET title = ${sqlQuote(title)},
          reason = ${sqlQuote(message)},
          raw_count = ${sqlQuote(count)},
          updated_at = ${sqlQuote(now)}
      WHERE id = ${sqlQuote(existing.id)};
    `);
    return { id: existing.id, topic, title, count, status: "observing", message };
  }

  const id = `obs_${randomUUID()}`;
  database.exec(`
    INSERT INTO recommendations (
      id, cluster_id, title, status, priority, reason, presentation_confidence,
      confirmation_issues_json, sample_summary_json, raw_count, high_quality_count,
      window_start, window_end, created_at, updated_at
    ) VALUES (${[
      id,
      clusterId,
      title,
      "observing",
      "low",
      message,
      "low",
      JSON.stringify(["sample_count_below_threshold"]),
      JSON.stringify([`最近出现 ${count} 次类似任务`]),
      count,
      0,
      now,
      now,
      now,
      now
    ].map(sqlQuote).join(", ")});
  `);
  return { id, topic, title, count, status: "observing", message };
}

export async function observeCurrent(database: Database, options: { recentTurns?: number; sessionPaths?: string[] } = {}): Promise<ObserveCurrentResult> {
  const config = loadConfig();
  const sessionPaths = options.sessionPaths ?? config.agents.codex.session_paths;
  const file = newestFile(findCodexRolloutFiles(sessionPaths));
  const recentTurns = options.recentTurns ?? 30;
  const samples = file ? parseCodexRollout(file) : [];
  const observed = samples
    .slice(-recentTurns)
    .filter((sample) => isRealTaskTurn(sample.raw_prompt ?? ""));

  let inserted = 0;
  const observedIds: string[] = [];
  const observedById = new Map<string, TaskSample>();
  for (const sample of observed) {
    observedIds.push(sample.id);
    observedById.set(sample.id, sample);
    if (insertSample(database, sample)) inserted += 1;
  }

  const updatedClusters = await refreshClusters(database);
  refreshRecommendations(database);
  const observing: ObservingWorkflow[] = [];
  if (observedIds.length > 0) {
    const rows = database.query<{ id: string; cluster_id: string | null }>(`
      SELECT id, cluster_id
      FROM task_samples
      WHERE id IN (${observedIds.map(sqlQuote).join(", ")})
        AND cluster_id IS NOT NULL
    `);
    const samplesByCluster = new Map<string, TaskSample[]>();
    for (const row of rows) {
      if (!row.cluster_id) continue;
      const sample = observedById.get(row.id);
      if (!sample) continue;
      samplesByCluster.set(row.cluster_id, [...(samplesByCluster.get(row.cluster_id) ?? []), sample]);
    }
    for (const [clusterId, clusterSamples] of samplesByCluster.entries()) {
      const cluster = database.get<{ label: string | null; sample_count: number }>(`
        SELECT label, sample_count
        FROM task_clusters
        WHERE id = ${sqlQuote(clusterId)}
        LIMIT 1
      `);
      if (!cluster) continue;
      const topic = inferTopic(clusterSamples, cluster.label);
      const item = upsertObservingRecommendation(database, clusterId, topic, Number(cluster.sample_count));
      if (item) observing.push(item);
    }
  }

  return {
    status: "ok",
    observed_tasks: observed.length,
    inserted_samples: inserted,
    updated_clusters: updatedClusters,
    observing_workflows: observing
  };
}
