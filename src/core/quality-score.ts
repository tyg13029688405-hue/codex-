import { TaskSample } from "../types";

export function computeQualityScore(sample: Omit<TaskSample, "quality_score">): number {
  let score = 0.5;
  if (!sample.has_revision_signal) score += 0.2;
  if (sample.wrote_files || sample.ran_commands || sample.used_tools) score += 0.2;
  if (sample.turn_count <= 3) score += 0.1;
  if (sample.has_revision_signal) score -= 0.3;
  if (sample.completion_confidence === "low") score = Math.min(score, 0.5);
  return Math.max(0, Math.min(1, Number(score.toFixed(2))));
}
