import fs from "node:fs";
import { TaskSample } from "../types";
import { Database, sqlQuote } from "./db";
import { mockTaskSamples } from "../mock/mock-sessions";
import { paths } from "./paths";
import { writeJson } from "./fs";
import { loadConfig } from "./config";
import { refreshRecommendations } from "./recommender";
import { enrichTaskSample } from "./task-labeler";
import { applyWorkflowAnchorInheritance, insertWorkflowAnchor } from "./workflow-anchor";
import { workflowSimilarity } from "./workflow-similarity";
import { averageStructureSimilarity, buildCommonPattern, reusabilityScore, variationPoints, workflowLabel } from "./workflow-pattern";
import { codexSamplesFromPaths, findCodexRolloutFiles } from "../adapters/codex";
import { notifyForRecommendations } from "./notifier";

export interface ScanResult {
  inserted_samples: number;
  updated_clusters: number;
  created_recommendations: number;
  notifications_sent?: number;
  notification_warnings?: string[];
  processed_files?: number;
  since_last?: boolean;
}

function pruneOldSamples(database: Database): void {
  const cutoff = new Date(Date.now() - 30 * 864e5).toISOString();
  database.exec(`DELETE FROM task_samples WHERE occurred_at < ${sqlQuote(cutoff)};`);
}

export function insertSample(database: Database, sample: TaskSample): boolean {
  const enriched = applyWorkflowAnchorInheritance(database, enrichTaskSample(sample));
  const existing = database.get<{ id: string }>(`SELECT id FROM task_samples WHERE id = ${sqlQuote(sample.id)} LIMIT 1`);
  if (existing) return false;
  database.exec(`
    INSERT INTO task_samples (
      id, agent, thread_id, source_session_id, task_type, prompt_length_bucket,
      has_context, has_output_format, turn_count, has_revision_signal, used_tools,
      produced_output, wrote_files, ran_commands, completion_confidence, quality_score, workspace_hash,
      task_labels_json, task_summary, input_summary, output_summary, constraints_json, cluster_id,
      is_workflow_anchor, is_anchor_followup, is_possible_anchor_followup, workflow_anchor_id,
      candidate_anchor_id, inherited_from_anchor, inheritance_confidence, anchor_resolution, anchor_followup_reason,
      occurred_at, session_ref, created_at
    ) VALUES (${[
      enriched.id,
      enriched.agent,
      enriched.thread_id,
      enriched.source_session_id,
      enriched.task_type,
      enriched.prompt_length_bucket,
      enriched.has_context,
      enriched.has_output_format,
      enriched.turn_count,
      enriched.has_revision_signal,
      enriched.used_tools,
      enriched.produced_output,
      enriched.wrote_files,
      enriched.ran_commands,
      enriched.completion_confidence,
      enriched.quality_score,
      enriched.workspace_hash,
      JSON.stringify(enriched.task_labels),
      enriched.task_summary,
      enriched.input_summary,
      enriched.output_summary,
      JSON.stringify(enriched.constraints ?? []),
      null,
      enriched.is_workflow_anchor ?? false,
      enriched.is_anchor_followup ?? false,
      enriched.is_possible_anchor_followup ?? false,
      enriched.workflow_anchor_id ?? null,
      enriched.candidate_anchor_id ?? null,
      enriched.inherited_from_anchor ?? false,
      enriched.inheritance_confidence ?? null,
      enriched.anchor_resolution ?? "none",
      enriched.anchor_followup_reason ?? null,
      enriched.occurred_at,
      enriched.session_ref,
      enriched.created_at
    ].map(sqlQuote).join(", ")});
  `);
  const anchorId = insertWorkflowAnchor(database, enriched);
  if (anchorId) {
    database.exec(`UPDATE task_samples SET workflow_anchor_id = ${sqlQuote(anchorId)} WHERE id = ${sqlQuote(enriched.id)};`);
  }
  return true;
}

interface SampleRow extends TaskSample {
  task_labels_json: string | null;
  constraints_json: string | null;
}

function hydrateSample(row: SampleRow): TaskSample {
  return {
    ...row,
    has_context: Boolean(row.has_context),
    has_output_format: Boolean(row.has_output_format),
    has_revision_signal: Boolean(row.has_revision_signal),
    used_tools: Boolean(row.used_tools),
    produced_output: Boolean(row.produced_output),
    wrote_files: Boolean(row.wrote_files),
    ran_commands: Boolean(row.ran_commands),
    is_workflow_anchor: Boolean(row.is_workflow_anchor),
    is_anchor_followup: Boolean(row.is_anchor_followup),
    is_possible_anchor_followup: Boolean(row.is_possible_anchor_followup),
    inherited_from_anchor: Boolean(row.inherited_from_anchor),
    task_labels: row.task_labels_json ? JSON.parse(row.task_labels_json) : undefined,
    constraints: row.constraints_json ? JSON.parse(row.constraints_json) : []
  };
}

function clusterIdFor(index: number): string {
  return `cluster_${String(index + 1).padStart(4, "0")}`;
}

export async function refreshClusters(database: Database): Promise<number> {
  const samples = database.query<SampleRow>("SELECT * FROM task_samples ORDER BY occurred_at ASC").map(hydrateSample).map(enrichTaskSample);
  database.exec("DELETE FROM task_clusters;");
  database.exec("UPDATE task_samples SET cluster_id = NULL;");

  const clusters: TaskSample[][] = [];
  for (const sample of samples) {
    let placed = false;
    for (const cluster of clusters) {
      const representative = cluster[0];
      if (sample.agent !== representative.agent || sample.workspace_hash !== representative.workspace_hash) continue;
      const similarity = workflowSimilarity(sample, representative);
      if (similarity.decision === "high_structure" || similarity.decision === "medium_semantic") {
        cluster.push(sample);
        placed = true;
        break;
      }
    }
    if (!placed) clusters.push([sample]);
  }

  const now = new Date().toISOString();
  let updated = 0;
  clusters.forEach((cluster, index) => {
    const clusterId = clusterIdFor(index);
    const pattern = buildCommonPattern(cluster);
    const reuse = reusabilityScore(cluster, pattern);
    const avgSimilarity = averageStructureSimilarity(cluster);
    const highQualityCount = cluster.filter((sample) => sample.completion_confidence !== "low" && sample.quality_score >= 0.7).length;
    const lastSeenAt = cluster.map((sample) => sample.occurred_at).sort().at(-1) ?? now;
    const label = workflowLabel(pattern);
    for (const sample of cluster) {
      database.exec(`UPDATE task_samples SET cluster_id = ${sqlQuote(clusterId)} WHERE id = ${sqlQuote(sample.id)};`);
    }
    database.exec(`
      INSERT INTO task_clusters (
        id, agent, workspace_hash, task_type, label, representative_sample_id,
        common_pattern_json, variation_points_json, reusability_score, avg_structure_similarity,
        sample_count, high_quality_count, last_seen_at, ignored_until, created_at, updated_at
      )
      VALUES (${[
        clusterId,
        cluster[0].agent,
        cluster[0].workspace_hash,
        `${pattern.task_type.category}.${pattern.task_type.subtype}`,
        label,
        cluster[0].id,
        JSON.stringify(pattern),
        JSON.stringify(variationPoints(cluster, pattern)),
        reuse,
        avgSimilarity,
        cluster.length,
        highQualityCount,
        lastSeenAt,
        null,
        now,
        now
      ].map(sqlQuote).join(", ")});
    `);
    updated += 1;
  });

  return updated;
}

export async function scanMock(database: Database): Promise<ScanResult> {
  pruneOldSamples(database);
  const samples = mockTaskSamples();
  let inserted = 0;
  for (const sample of samples) {
    if (insertSample(database, sample)) inserted += 1;
  }
  const updatedClusters = await refreshClusters(database);
  const createdRecommendations = refreshRecommendations(database);
  const notifications = notifyForRecommendations(database, createdRecommendations);
  const result = {
    inserted_samples: inserted,
    updated_clusters: updatedClusters,
    created_recommendations: createdRecommendations.length,
    notifications_sent: notifications.sent,
    notification_warnings: notifications.warnings
  };
  writeJson(`${paths.export}/latest_recommendations.json`, createdRecommendations);
  return result;
}

interface AgentCursor {
  last_session_mtime_ms?: number;
  last_scan_at?: string;
}

function readCursor(database: Database, agent: string): AgentCursor {
  const row = database.get<{ cursor_json: string | null }>(`SELECT cursor_json FROM scan_cursors WHERE agent = ${sqlQuote(agent)} LIMIT 1`);
  if (!row?.cursor_json) return {};
  try {
    return JSON.parse(row.cursor_json) as AgentCursor;
  } catch {
    return {};
  }
}

function writeCursor(database: Database, agent: string, cursor: AgentCursor): void {
  const now = new Date().toISOString();
  database.exec(`
    INSERT OR REPLACE INTO scan_cursors (agent, cursor_json, updated_at)
    VALUES (${[agent, JSON.stringify(cursor), now].map(sqlQuote).join(", ")});
  `);
}

function maxMtime(files: string[]): number | undefined {
  let max: number | undefined;
  for (const file of files) {
    try {
      const mtime = fs.statSync(file).mtimeMs;
      max = max === undefined ? mtime : Math.max(max, mtime);
    } catch {
      continue;
    }
  }
  return max;
}

export async function scanReal(database: Database, options: { sinceLast?: boolean } = {}): Promise<ScanResult> {
  pruneOldSamples(database);
  const config = loadConfig();
  let inserted = 0;
  let processedFiles = 0;
  if (config.agents.codex.enabled) {
    const cursor = readCursor(database, "codex");
    const allFiles = findCodexRolloutFiles(config.agents.codex.session_paths);
    const since = options.sinceLast ? cursor.last_session_mtime_ms : undefined;
    const eligibleFiles = since === undefined
      ? allFiles
      : allFiles.filter((file) => {
        try {
          return fs.statSync(file).mtimeMs > since;
        } catch {
          return false;
        }
      });
    processedFiles = eligibleFiles.length;
    for (const sample of codexSamplesFromPaths(config.agents.codex.session_paths, since)) {
      if (insertSample(database, sample)) inserted += 1;
    }
    const latestMtime = maxMtime(allFiles);
    if (latestMtime !== undefined) {
      writeCursor(database, "codex", {
        last_session_mtime_ms: latestMtime,
        last_scan_at: new Date().toISOString()
      });
    }
  }
  const updatedClusters = await refreshClusters(database);
  const createdRecommendations = refreshRecommendations(database);
  const notifications = notifyForRecommendations(database, createdRecommendations);
  return {
    inserted_samples: inserted,
    updated_clusters: updatedClusters,
    created_recommendations: createdRecommendations.length,
    notifications_sent: notifications.sent,
    notification_warnings: notifications.warnings,
    processed_files: processedFiles,
    since_last: Boolean(options.sinceLast)
  };
}
