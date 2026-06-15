import fs from "node:fs";
import path from "node:path";
import { extractRawPrompt } from "../core/raw-extractor";
import { constraintSet, labelToString, labelsToStringSet, normalizeLabel, parseLabel, parseLabelSet } from "../core/labels";
import { TaskLabels, TaskSample } from "../types";
import { workflowSimilarity } from "../core/workflow-similarity";
import { averageStructureSimilarity, buildCommonPattern, reusabilityScore } from "../core/workflow-pattern";

interface EvalReport {
  raw_prompt_extraction: Record<string, unknown>;
  pairwise_matching: Record<string, unknown>;
  recommendation: Record<string, unknown>;
}

function parseCsv(file: string): Record<string, string>[] {
  const text = fs.readFileSync(file, "utf8").replace(/^\uFEFF/, "");
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    const next = text[i + 1];
    if (quoted) {
      if (ch === '"' && next === '"') {
        cell += '"';
        i += 1;
      } else if (ch === '"') {
        quoted = false;
      } else {
        cell += ch;
      }
    } else if (ch === '"') {
      quoted = true;
    } else if (ch === ",") {
      row.push(cell);
      cell = "";
    } else if (ch === "\n") {
      row.push(cell.replace(/\r$/, ""));
      rows.push(row);
      row = [];
      cell = "";
    } else {
      cell += ch;
    }
  }
  if (cell || row.length) {
    row.push(cell.replace(/\r$/, ""));
    rows.push(row);
  }
  const headers = rows.shift() ?? [];
  return rows.filter((r) => r.some(Boolean)).map((r) => Object.fromEntries(headers.map((h, i) => [h, r[i] ?? ""])));
}

function accuracy(items: Array<{ expected: string; actual: string }>): number {
  if (items.length === 0) return 0;
  return round(items.filter((item) => item.expected === item.actual).length / items.length);
}

function f1(expectedSets: string[][], actualSets: string[][]): { precision: number; recall: number; f1: number } {
  let tp = 0;
  let fp = 0;
  let fn = 0;
  for (let i = 0; i < expectedSets.length; i += 1) {
    const expected = new Set(expectedSets[i]);
    const actual = new Set(actualSets[i]);
    for (const item of actual) {
      if (expected.has(item)) tp += 1;
      else fp += 1;
    }
    for (const item of expected) {
      if (!actual.has(item)) fn += 1;
    }
  }
  const precision = tp + fp === 0 ? 0 : tp / (tp + fp);
  const recall = tp + fn === 0 ? 0 : tp / (tp + fn);
  return {
    precision: round(precision),
    recall: round(recall),
    f1: round(precision + recall === 0 ? 0 : (2 * precision * recall) / (precision + recall))
  };
}

function round(value: number): number {
  return Number(value.toFixed(3));
}

function inRange(value: number, range: string): boolean {
  const [lo, hi] = range.split("-").map(Number);
  return value >= lo && value <= hi;
}

function makeTaskSample(row: Record<string, string>): TaskSample {
  const taskType = parseLabel(row.expected_task_type);
  const outputGoal = parseLabel(row.expected_output_goal);
  const labels: TaskLabels = {
    task_type: taskType,
    input_dependencies: parseLabelSet(row.expected_input_dependencies).map(parseLabel),
    output_goal: outputGoal,
    output_formats: parseLabelSet(row.expected_output_format).map(parseLabel),
    tool_behaviors: toolBehaviors(row.tool_behavior),
    fixed_contexts: fixedContexts(row.expected_constraints)
  };
  return {
    id: row.case_id,
    agent: row.agent_type === "claude" ? "claude" : "codex",
    thread_id: row.case_id,
    source_session_id: row.case_id,
    task_type: normalizeLabel(row.expected_task_type),
    prompt_length_bucket: "medium",
    has_context: labels.fixed_contexts.length > 0,
    has_output_format: labels.output_formats.length > 0,
    turn_count: Number(row.turn_count || 2),
    has_revision_signal: row.has_retry_instruction === "true",
    used_tools: Boolean(row.tool_behavior && row.tool_behavior !== "none"),
    produced_output: true,
    wrote_files: row.wrote_files === "true",
    ran_commands: row.ran_commands === "true",
    completion_confidence: row.completion_confidence as TaskSample["completion_confidence"],
    quality_score: Number(row.expected_quality_score || 0),
    workspace_hash: row.workspace_group,
    task_labels: labels,
    constraints: constraintSet(row.expected_constraints),
    task_summary: `${normalizeLabel(row.expected_task_type)} task producing ${normalizeLabel(row.expected_output_goal)}. ${row.user_prompt_summary}`,
    input_summary: `Uses ${parseLabelSet(row.expected_input_dependencies).join(", ")}. ${row.user_prompt_summary}`,
    output_summary: `Outputs ${normalizeLabel(row.expected_output_goal)} as ${parseLabelSet(row.expected_output_format).join(", ")}. ${row.assistant_output_summary}`,
    cluster_id: row.expected_cluster_id,
    occurred_at: dayToIso(row.created_day),
    session_ref: `fixture://${row.case_id}`,
    created_at: dayToIso(row.created_day)
  };
}

function toolBehaviors(value: string): TaskLabels["tool_behaviors"] {
  const text = value.toLowerCase();
  const labels: TaskLabels["tool_behaviors"] = [];
  if (text.includes("read")) labels.push(parseLabel("read.read_file"));
  if (text.includes("write") || text.includes("edit")) labels.push(parseLabel("write.write_file"));
  if (text.includes("run") || text.includes("command")) labels.push(parseLabel("execute.run_script"));
  if (text.includes("search")) labels.push(parseLabel("search.search_web"));
  return labels;
}

function fixedContexts(constraints: string): TaskLabels["fixed_contexts"] {
  const labels: TaskLabels["fixed_contexts"] = [];
  if (constraints.includes("follow") || constraints.includes("style")) labels.push(parseLabel("team_context.coding_standard"));
  if (constraints.includes("output") || constraints.includes("json") || constraints.includes("format")) labels.push(parseLabel("output_constraint.output_format_rule"));
  return labels;
}

function dayToIso(day: string): string {
  const n = Number((day || "D1").replace(/^D/i, "")) || 1;
  const base = Date.UTC(2026, 5, 1, 10, 0, 0);
  return new Date(base + (n - 1) * 864e5).toISOString();
}

function rawPromptMetrics(rows: Record<string, string>[]) {
  const taskAcc: Array<{ expected: string; actual: string }> = [];
  const goalAcc: Array<{ expected: string; actual: string }> = [];
  const expectedInputs: string[][] = [];
  const actualInputs: string[][] = [];
  const expectedFormats: string[][] = [];
  const actualFormats: string[][] = [];
  const expectedConstraints: string[][] = [];
  const actualConstraints: string[][] = [];
  const mismatches: Record<string, unknown>[] = [];
  const qualityErrors: number[] = [];

  for (const row of rows) {
    const pred = extractRawPrompt({
      case_id: row.case_id,
      raw_user_prompt_zh: row.raw_user_prompt_zh,
      raw_assistant_summary: row.raw_assistant_summary,
      raw_tool_events: row.raw_tool_events
    });
    const expectedTask = normalizeLabel(row.expected_task_type);
    const actualTask = labelToString(pred.task_type);
    const expectedGoal = normalizeLabel(row.expected_output_goal);
    const actualGoal = labelToString(pred.output_goal);
    taskAcc.push({ expected: expectedTask, actual: actualTask });
    goalAcc.push({ expected: expectedGoal, actual: actualGoal });
    expectedInputs.push(parseLabelSet(row.expected_input_dependencies));
    actualInputs.push(labelsToStringSet(pred.input_dependencies));
    expectedFormats.push(parseLabelSet(row.expected_output_format));
    actualFormats.push(labelsToStringSet(pred.output_formats));
    expectedConstraints.push(constraintSet(row.expected_constraints));
    actualConstraints.push(pred.constraints.sort());
    qualityErrors.push(Math.abs(Number(row.expected_quality_score || 0) - pred.quality_score));
    if (expectedTask !== actualTask || expectedGoal !== actualGoal) {
      mismatches.push({ id: row.case_id, expected_task_type: expectedTask, actual_task_type: actualTask, expected_output_goal: expectedGoal, actual_output_goal: actualGoal });
    }
  }
  const allPredLabels = rows.map((row) => extractRawPrompt({
    raw_user_prompt_zh: row.raw_user_prompt_zh,
    raw_assistant_summary: row.raw_assistant_summary,
    raw_tool_events: row.raw_tool_events
  }));
  const unknownCount = allPredLabels.filter((pred) => labelToString(pred.task_type) === "unknown.other" || labelToString(pred.output_goal) === "unknown.other").length;
  return {
    "task_type accuracy": accuracy(taskAcc),
    "output_goal accuracy": accuracy(goalAcc),
    "input_dependency F1": f1(expectedInputs, actualInputs),
    "output_format F1": f1(expectedFormats, actualFormats),
    "constraint F1": f1(expectedConstraints, actualConstraints),
    "unknown rate": round(unknownCount / rows.length),
    "quality_score MAE": round(qualityErrors.reduce((sum, item) => sum + item, 0) / qualityErrors.length),
    mismatches: mismatches.slice(0, 20)
  };
}

function pairwiseMetrics(rows: Record<string, string>[], taskSamples: Map<string, TaskSample>) {
  let tp = 0, fp = 0, fn = 0, tn = 0;
  const falsePositives: Record<string, unknown>[] = [];
  const falseNegatives: Record<string, unknown>[] = [];
  const rangeMisses: Record<string, unknown>[] = [];
  for (const row of rows) {
    const a = taskSamples.get(row.task_a_id)!;
    const b = taskSamples.get(row.task_b_id)!;
    const sim = workflowSimilarity(a, b);
    const pred = sim.decision === "high_structure" || sim.decision === "medium_semantic";
    const expected = row.expected_same_workflow === "true";
    if (pred && expected) tp += 1;
    else if (pred && !expected) {
      fp += 1;
      falsePositives.push({ pair_id: row.pair_id, task_a_id: row.task_a_id, task_b_id: row.task_b_id, structure_similarity: sim.structure_similarity, semantic_similarity: sim.semantic_similarity, reason: row.reason });
    } else if (!pred && expected) {
      fn += 1;
      falseNegatives.push({ pair_id: row.pair_id, task_a_id: row.task_a_id, task_b_id: row.task_b_id, structure_similarity: sim.structure_similarity, semantic_similarity: sim.semantic_similarity, reason: row.reason });
    } else tn += 1;
    if (!inRange(sim.structure_similarity, row.expected_structure_similarity_range) || !inRange(sim.semantic_similarity, row.expected_semantic_similarity_range)) {
      rangeMisses.push({ pair_id: row.pair_id, expected_structure_range: row.expected_structure_similarity_range, actual_structure: sim.structure_similarity, expected_semantic_range: row.expected_semantic_similarity_range, actual_semantic: sim.semantic_similarity });
    }
  }
  const precision = tp + fp === 0 ? 0 : tp / (tp + fp);
  const recall = tp + fn === 0 ? 0 : tp / (tp + fn);
  return {
    precision: round(precision),
    recall: round(recall),
    false_positive_rate: round(fp + tn === 0 ? 0 : fp / (fp + tn)),
    false_positives: falsePositives,
    false_negatives: falseNegatives,
    true_positives: tp,
    true_negatives: tn,
    range_misses: rangeMisses.slice(0, 20)
  };
}

function recommendationMetrics(rows: Record<string, string>[], taskRows: Record<string, string>[], taskSamples: Map<string, TaskSample>) {
  const byCluster = new Map<string, TaskSample[]>();
  for (const sample of taskSamples.values()) {
    const id = sample.cluster_id!;
    byCluster.set(id, [...(byCluster.get(id) ?? []), sample]);
  }
  const actualTrigger = new Map<string, { trigger: boolean; priority: string; reusability: number; reason: string }>();
  for (const [clusterId, samples] of byCluster.entries()) {
    const pattern = buildCommonPattern(samples);
    const reusable = reusabilityScore(samples, pattern);
    const avgStructure = averageStructureSimilarity(samples);
    const days = new Set(samples.map((s) => s.occurred_at.slice(0, 10))).size;
    const rawCount = samples.length;
    const highQuality = samples.filter((s) => s.completion_confidence !== "low" && s.quality_score >= 0.7).length;
    const trigger = rawCount >= 3 && days >= 2 && highQuality >= 2 && reusable >= 0.7 && avgStructure >= 0.55;
    actualTrigger.set(clusterId, { trigger, priority: trigger ? "high" : "none", reusability: reusable, reason: `raw=${rawCount},days=${days},hq=${highQuality},reuse=${reusable},structure=${avgStructure}` });
  }
  let tp = 0, fp = 0, fn = 0, tn = 0;
  const falseRecommendations: Record<string, unknown>[] = [];
  const missedRecommendations: Record<string, unknown>[] = [];
  for (const row of rows) {
    const actual = actualTrigger.get(row.cluster_id) ?? { trigger: false, priority: "none", reusability: 0, reason: "no samples" };
    const expected = row.should_trigger_recommendation === "true";
    if (actual.trigger && expected) tp += 1;
    else if (actual.trigger && !expected) {
      fp += 1;
      falseRecommendations.push({ cluster_id: row.cluster_id, actual, expected_reason: row.reason });
    } else if (!actual.trigger && expected) {
      fn += 1;
      missedRecommendations.push({ cluster_id: row.cluster_id, actual, expected_reason: row.reason });
    } else tn += 1;
  }
  const precision = tp + fp === 0 ? 0 : tp / (tp + fp);
  const recall = tp + fn === 0 ? 0 : tp / (tp + fn);
  return {
    precision: round(precision),
    recall: round(recall),
    false_recommendations: falseRecommendations,
    missed_recommendations: missedRecommendations,
    true_positives: tp,
    true_negatives: tn
  };
}

export function runEvaluation(root: string): EvalReport {
  const rawRows = parseCsv(path.join(root, "skillsense_raw_prompt_fixture_testset.csv"));
  const pairRows = parseCsv(path.join(root, "skillsense_pairwise_testset.csv"));
  const recRows = parseCsv(path.join(root, "skillsense_recommendation_testset.csv"));
  const taskRows = parseCsv(path.join(root, "skillsense_task_samples_testset.csv"));
  const samples = new Map(taskRows.map((row) => [row.case_id, makeTaskSample(row)]));
  return {
    raw_prompt_extraction: rawPromptMetrics(rawRows),
    pairwise_matching: pairwiseMetrics(pairRows, samples),
    recommendation: recommendationMetrics(recRows, taskRows, samples)
  };
}

if (require.main === module) {
  const root = process.argv[2] ?? process.env.SKILLSENSE_EVAL_DIR ?? path.resolve(__dirname, "..", "..", "fixtures", "eval");
  process.stdout.write(`${JSON.stringify(runEvaluation(root), null, 2)}\n`);
}
