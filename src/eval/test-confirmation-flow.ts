import { Database } from "../core/db";
import { TaskSample } from "../types";
import { computeQualityScore } from "../core/quality-score";
import { enrichTaskSample } from "../core/task-labeler";
import { refreshWorkflowConfirmationQueue, listWorkflowConfirmationItems } from "../core/workflow-confirmation";
import { sqlQuote } from "../core/db";

function sample(id: string, daysAgo: number, text: string): TaskSample {
  const occurredAt = new Date(Date.now() - daysAgo * 864e5);
  occurredAt.setUTCHours(10, 0, 0, 0);
  const base = {
    id,
    agent: "codex" as const,
    thread_id: id,
    source_session_id: id,
    task_type: "unknown.other",
    prompt_length_bucket: "long" as const,
    has_context: true,
    has_output_format: true,
    turn_count: 2,
    has_revision_signal: false,
    used_tools: false,
    produced_output: true,
    wrote_files: false,
    ran_commands: false,
    completion_confidence: "high" as const,
    workspace_hash: "paper-workspace",
    occurred_at: occurredAt.toISOString(),
    session_ref: text,
    created_at: new Date().toISOString()
  };
  return { ...base, quality_score: computeQualityScore(base) };
}

export function seedPaperConfirmationFixture(database: Database): void {
  database.init();
  const prompts = [
    "论文草稿结构清晰但舞段分析散落，章节重叠，需要集中舞段分析、改论文语气、补脚注。",
    "请优化论文章节结构，把舞段分析独立出来，整合重复章节，调整为学术论文语气并补充脚注方向。",
    "这篇论文需要重组章节，舞段分析要集中，文化融合单独成章，口语化表述改为论文语气，脚注太少。"
  ];
  for (let i = 0; i < prompts.length; i += 1) {
    const enriched = enrichTaskSample(sample(`paper-confirm-${i + 1}`, 2 - i, prompts[i]));
    database.exec(`
      INSERT OR REPLACE INTO task_samples (
        id, agent, thread_id, source_session_id, task_type, prompt_length_bucket,
        has_context, has_output_format, turn_count, has_revision_signal, used_tools,
        produced_output, wrote_files, ran_commands, completion_confidence, quality_score, workspace_hash,
        task_labels_json, task_summary, input_summary, output_summary, constraints_json, cluster_id,
        occurred_at, session_ref, created_at
      ) VALUES (${[
        enriched.id, enriched.agent, enriched.thread_id, enriched.source_session_id, enriched.task_type,
        enriched.prompt_length_bucket, enriched.has_context, enriched.has_output_format, enriched.turn_count,
        enriched.has_revision_signal, enriched.used_tools, enriched.produced_output, enriched.wrote_files,
        enriched.ran_commands, enriched.completion_confidence, enriched.quality_score, enriched.workspace_hash,
        JSON.stringify(enriched.task_labels), enriched.task_summary, enriched.input_summary, enriched.output_summary,
        JSON.stringify(["restructure_sections", "use_academic_tone", "add_footnotes", "centralize_analysis_section"]),
        "cluster_paper_confirmation", enriched.occurred_at, enriched.session_ref, enriched.created_at
      ].map(sqlQuote).join(", ")});
    `);
  }
  database.exec(`
    INSERT OR REPLACE INTO task_clusters (
      id, agent, workspace_hash, task_type, label, representative_sample_id,
      common_pattern_json, variation_points_json, reusability_score, avg_structure_similarity,
      sample_count, high_quality_count, last_seen_at, ignored_until, created_at, updated_at
    ) VALUES (${[
      "cluster_paper_confirmation",
      "codex",
      "paper-workspace",
      "unknown.other",
      "重复工作流",
      "paper-confirm-1",
      JSON.stringify({}),
      JSON.stringify([]),
      0.2,
      1,
      3,
      3,
      new Date().toISOString(),
      null,
      new Date().toISOString(),
      new Date().toISOString()
    ].map(sqlQuote).join(", ")});
  `);
  refreshWorkflowConfirmationQueue(database);
}

if (require.main === module) {
  const database = new Database(process.argv[2]);
  seedPaperConfirmationFixture(database);
  process.stdout.write(`${JSON.stringify(listWorkflowConfirmationItems(database), null, 2)}\n`);
}
