import { TaskLabels, TaskSample, TaxonomyLabel } from "../types";
import { collectionScore, singleLabelScore, workflowSimilarity, isUnknownOrOther } from "./workflow-similarity";
import { titleForWorkflow } from "./workflow-presentation";

export interface CommonWorkflowPattern {
  task_type: TaxonomyLabel;
  input_dependencies: TaxonomyLabel[];
  output_goal: TaxonomyLabel;
  output_formats: TaxonomyLabel[];
  tool_behaviors: TaxonomyLabel[];
  fixed_contexts: TaxonomyLabel[];
  constraints: string[];
}

function key(label: TaxonomyLabel): string {
  return `${label.category}.${label.subtype}`;
}

function mostCommonLabel(labels: TaxonomyLabel[]): TaxonomyLabel {
  const counts = new Map<string, { label: TaxonomyLabel; count: number }>();
  for (const label of labels) {
    const value = counts.get(key(label));
    counts.set(key(label), { label, count: (value?.count ?? 0) + 1 });
  }
  return [...counts.values()].sort((a, b) => b.count - a.count)[0]?.label ?? { category: "unknown", subtype: "other" };
}

function commonCollection(samples: TaskSample[], selector: (labels: TaskLabels) => TaxonomyLabel[]): TaxonomyLabel[] {
  const threshold = Math.max(2, Math.ceil(samples.length / 2));
  const counts = new Map<string, { label: TaxonomyLabel; count: number }>();
  for (const sample of samples) {
    for (const label of selector(sample.task_labels!)) {
      const value = counts.get(key(label));
      counts.set(key(label), { label, count: (value?.count ?? 0) + 1 });
    }
  }
  return [...counts.values()].filter((item) => item.count >= threshold).map((item) => item.label);
}

function commonConstraints(samples: TaskSample[]): string[] {
  const threshold = Math.max(2, Math.ceil(samples.length / 2));
  const counts = new Map<string, number>();
  for (const sample of samples) {
    for (const constraint of sample.constraints ?? []) counts.set(constraint, (counts.get(constraint) ?? 0) + 1);
  }
  return [...counts.entries()].filter(([, count]) => count >= threshold).map(([constraint]) => constraint);
}

export function buildCommonPattern(samples: TaskSample[]): CommonWorkflowPattern {
  return {
    task_type: mostCommonLabel(samples.map((sample) => sample.task_labels!.task_type)),
    input_dependencies: commonCollection(samples, (labels) => labels.input_dependencies),
    output_goal: mostCommonLabel(samples.map((sample) => sample.task_labels!.output_goal)),
    output_formats: commonCollection(samples, (labels) => labels.output_formats),
    tool_behaviors: commonCollection(samples, (labels) => labels.tool_behaviors),
    fixed_contexts: commonCollection(samples, (labels) => labels.fixed_contexts),
    constraints: commonConstraints(samples)
  };
}

function stableCollectionScore(samples: TaskSample[], common: TaxonomyLabel[], selector: (labels: TaskLabels) => TaxonomyLabel[]): number {
  if (samples.length === 0) return 0;
  return samples.reduce((sum, sample) => sum + collectionScore(selector(sample.task_labels!), common), 0) / samples.length;
}

function constraintOverlap(samples: TaskSample[]): number {
  const all = new Set(samples.flatMap((sample) => sample.constraints ?? []));
  if (all.size === 0) return 0;
  const repeated = commonConstraints(samples).length;
  return repeated / all.size;
}

export function reusabilityScore(samples: TaskSample[], pattern: CommonWorkflowPattern): number {
  let score = 0.4;
  const inputStable = stableCollectionScore(samples, pattern.input_dependencies, (labels) => labels.input_dependencies) >= 0.6;
  const outputGoalStable = samples.every((sample) => singleLabelScore(sample.task_labels!.output_goal, pattern.output_goal) >= 0.7);
  const outputFormatStable = stableCollectionScore(samples, pattern.output_formats, (labels) => labels.output_formats) >= 0.6;
  const constraintsStable = constraintOverlap(samples) >= 0.5;
  const highQualityCount = samples.filter((sample) => sample.completion_confidence !== "low" && sample.quality_score >= 0.7).length;
  const unknownRatio = samples.filter((sample) => isUnknownOrOther(sample.task_labels!)).length / samples.length;
  const lowConfidenceRatio = samples.filter((sample) => sample.completion_confidence === "low").length / samples.length;
  const tooBroad = pattern.task_type.category === "unknown" || pattern.output_goal.category === "unknown";

  if (inputStable) score += 0.15;
  if (outputGoalStable) score += 0.15;
  if (outputFormatStable) score += 0.10;
  if (constraintsStable) score += 0.10;
  if (highQualityCount >= 2) score += 0.10;
  if (!tooBroad) score += 0.10;
  if (tooBroad) score -= 0.20;
  if (!outputGoalStable) score -= 0.15;
  if (unknownRatio > 0.3) score -= 0.10;
  if (lowConfidenceRatio > 0.3) score -= 0.10;
  return Math.max(0, Math.min(1, Number(score.toFixed(3))));
}

export function averageStructureSimilarity(samples: TaskSample[]): number {
  if (samples.length <= 1) return 1;
  let total = 0;
  let pairs = 0;
  for (let i = 0; i < samples.length; i += 1) {
    for (let j = i + 1; j < samples.length; j += 1) {
      total += workflowSimilarity(samples[i], samples[j]).structure_similarity;
      pairs += 1;
    }
  }
  return Number((total / pairs).toFixed(3));
}

export function variationPoints(samples: TaskSample[], pattern: CommonWorkflowPattern): string[] {
  const points: string[] = [];
  if (!samples.every((sample) => collectionScore(sample.task_labels!.input_dependencies, pattern.input_dependencies) >= 0.8)) {
    points.push("input dependencies vary");
  }
  if (!samples.every((sample) => collectionScore(sample.task_labels!.output_formats, pattern.output_formats) >= 0.8)) {
    points.push("output format sometimes varies");
  }
  if (!samples.every((sample) => collectionScore(sample.task_labels!.fixed_contexts, pattern.fixed_contexts) >= 0.8)) {
    points.push("fixed context sometimes varies");
  }
  return points;
}

export function workflowLabel(pattern: CommonWorkflowPattern): string {
  return titleForWorkflow(`${pattern.task_type.category}.${pattern.task_type.subtype}`);
}
