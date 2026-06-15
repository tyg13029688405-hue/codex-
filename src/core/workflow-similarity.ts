import { TaskLabels, TaskSample, TaxonomyLabel } from "../types";

export interface SimilarityBreakdown {
  structure_similarity: number;
  semantic_similarity: number;
  task_type_score: number;
  input_dependency_score: number;
  output_goal_score: number;
  output_format_score: number;
  tool_behavior_score: number;
  fixed_context_score: number;
  decision: "high_structure" | "medium_semantic" | "model_review_needed" | "low_similarity";
}

function labelKey(label: TaxonomyLabel): string {
  return `${label.category}.${label.subtype}`;
}

function isUnknown(label: TaxonomyLabel): boolean {
  return label.category === "unknown" || label.subtype === "other";
}

export function singleLabelScore(a: TaxonomyLabel, b: TaxonomyLabel): number {
  if (isUnknown(a) || isUnknown(b)) return labelKey(a) === labelKey(b) ? 0.3 : 0.2;
  const splitTestPair = a.category === "code_generation" && b.category === "code_generation"
    && [a.subtype, b.subtype].includes("write_unit_tests")
    && [a.subtype, b.subtype].includes("write_e2e_tests");
  if (splitTestPair) return 0.55;
  if (a.category === b.category && a.subtype === b.subtype) return 1;
  if (a.category === b.category) return 0.7;
  return 0;
}

function bestCollectionMatch(item: TaxonomyLabel, others: TaxonomyLabel[]): number {
  if (others.length === 0) return isUnknown(item) ? 0.2 : 0;
  return Math.max(...others.map((other) => {
    if (isUnknown(item) || isUnknown(other)) return labelKey(item) === labelKey(other) ? 0.2 : 0;
    if (item.category === other.category && item.subtype === other.subtype) return 1;
    if (item.category === other.category) return 0.6;
    return 0;
  }));
}

export function collectionScore(a: TaxonomyLabel[], b: TaxonomyLabel[]): number {
  if (a.length === 0 && b.length === 0) return 1;
  const all = [...a, ...b];
  if (all.length === 0) return 1;
  const matched = all.reduce((sum, item, index) => {
    const target = index < a.length ? b : a;
    return sum + bestCollectionMatch(item, target);
  }, 0);
  return Number((matched / all.length).toFixed(3));
}

function tokenSimilarity(a = "", b = ""): number {
  const left = new Set(a.toLowerCase().split(/[^a-z0-9_.]+/).filter(Boolean));
  const right = new Set(b.toLowerCase().split(/[^a-z0-9_.]+/).filter(Boolean));
  if (left.size === 0 && right.size === 0) return 1;
  const intersection = [...left].filter((item) => right.has(item)).length;
  const union = new Set([...left, ...right]).size;
  return union === 0 ? 0 : Number((intersection / union).toFixed(3));
}

export function structureSimilarity(a: TaskLabels, b: TaskLabels): SimilarityBreakdown {
  const taskTypeScore = singleLabelScore(a.task_type, b.task_type);
  const inputDependencyScore = collectionScore(a.input_dependencies, b.input_dependencies);
  const outputGoalScore = singleLabelScore(a.output_goal, b.output_goal);
  const outputFormatScore = collectionScore(a.output_formats, b.output_formats);
  const toolBehaviorScore = collectionScore(a.tool_behaviors, b.tool_behaviors);
  const fixedContextScore = collectionScore(a.fixed_contexts, b.fixed_contexts);
  const structure = Number((
    taskTypeScore * 0.30 +
    inputDependencyScore * 0.20 +
    outputGoalScore * 0.20 +
    outputFormatScore * 0.10 +
    toolBehaviorScore * 0.10 +
    fixedContextScore * 0.10
  ).toFixed(3));

  return {
    structure_similarity: structure,
    semantic_similarity: 0,
    task_type_score: taskTypeScore,
    input_dependency_score: inputDependencyScore,
    output_goal_score: outputGoalScore,
    output_format_score: outputFormatScore,
    tool_behavior_score: toolBehaviorScore,
    fixed_context_score: fixedContextScore,
    decision: structure >= 0.75 && taskTypeScore >= 0.7 && outputGoalScore >= 0.7 ? "high_structure" : "low_similarity"
  };
}

export function workflowSimilarity(a: TaskSample, b: TaskSample): SimilarityBreakdown {
  const labelsA = a.task_labels;
  const labelsB = b.task_labels;
  if (!labelsA || !labelsB) {
    return {
      structure_similarity: 0,
      semantic_similarity: 0,
      task_type_score: 0,
      input_dependency_score: 0,
      output_goal_score: 0,
      output_format_score: 0,
      tool_behavior_score: 0,
      fixed_context_score: 0,
      decision: "low_similarity"
    };
  }
  const breakdown = structureSimilarity(labelsA, labelsB);
  const semantic = Number((
    tokenSimilarity(a.task_summary, b.task_summary) * 0.50 +
    tokenSimilarity(a.input_summary, b.input_summary) * 0.20 +
    tokenSimilarity(a.output_summary, b.output_summary) * 0.30
  ).toFixed(3));
  breakdown.semantic_similarity = semantic;

  if (hardSplit(a, b)) {
    breakdown.decision = "low_similarity";
    return breakdown;
  }

  const splitTestPair = labelsA.task_type.category === "code_generation" && labelsB.task_type.category === "code_generation"
    && [labelsA.task_type.subtype, labelsB.task_type.subtype].includes("write_unit_tests")
    && [labelsA.task_type.subtype, labelsB.task_type.subtype].includes("write_e2e_tests");
  const agentArtifactBridge = [labelsA.output_goal.category, labelsB.output_goal.category].every((category) => category === "agent_artifact")
    && [labelsA.task_type.category, labelsB.task_type.category].every((category) => ["agent_workflow", "prompt_engineering"].includes(category));
  if (!splitTestPair && breakdown.structure_similarity >= 0.75 && breakdown.task_type_score >= 0.7 && breakdown.output_goal_score >= 0.7) {
    breakdown.decision = "high_structure";
  } else if (!splitTestPair && breakdown.structure_similarity >= 0.55 && (semantic >= 0.70 || (breakdown.task_type_score >= 0.7 && breakdown.output_goal_score >= 0.4))) {
    breakdown.decision = "medium_semantic";
  } else if (agentArtifactBridge && breakdown.structure_similarity >= 0.40) {
    breakdown.decision = "medium_semantic";
  } else if (breakdown.structure_similarity >= 0.55 && semantic >= 0.50) {
    breakdown.decision = "model_review_needed";
  } else {
    breakdown.decision = "low_similarity";
  }

  return breakdown;
}

export function isUnknownOrOther(labels: TaskLabels): boolean {
  return isUnknown(labels.task_type) || isUnknown(labels.output_goal);
}

function hardSplit(a: TaskSample, b: TaskSample): boolean {
  const left = a.task_labels!;
  const right = b.task_labels!;
  const taskPair = [left.task_type.subtype, right.task_type.subtype].sort().join("|");
  const goalPair = [left.output_goal.subtype, right.output_goal.subtype].sort().join("|");
  const lowQualityPair = a.quality_score < 0.7 && b.quality_score < 0.7;

  if (left.task_type.category === "code_generation" && right.task_type.category === "code_generation" && taskPair === "write_e2e_tests|write_unit_tests") return true;
  if (left.task_type.category === "code_quality" && right.task_type.category === "code_quality" && taskPair === "accessibility_review|security_review") return true;
  if (left.task_type.category === "debugging" && right.task_type.category === "debugging" && taskPair === "investigate_build_failure|investigate_runtime_issue") return true;
  if (left.task_type.category === "git_workflow" && right.task_type.category === "git_workflow" && taskPair === "write_pr_description|write_release_summary") return true;
  if (left.output_goal.category === "documentation_artifact" && right.output_goal.category === "documentation_artifact" && goalPair === "pr_description|release_notes") return true;
  if (lowQualityPair && left.task_type.category === "dependency_management" && right.task_type.category === "dependency_management") return true;
  return false;
}
