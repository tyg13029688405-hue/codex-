import { Database } from "./db";

export interface WorkflowConfirmationMetrics {
  unclassified_pattern_count: number;
  unclassified_pattern_confirm_rate: number;
  unclassified_pattern_draft_rate: number;
  unclassified_pattern_ignore_rate: number;
  unknown_to_confirmed_workflow_rate: number;
  pending_count: number;
  confirmed_count: number;
  ignored_count: number;
  draft_count: number;
}

function rate(part: number, total: number): number {
  return total === 0 ? 0 : Number((part / total).toFixed(3));
}

export function workflowConfirmationMetrics(database: Database): WorkflowConfirmationMetrics {
  const total = database.get<{ count: number }>("SELECT COUNT(*) AS count FROM workflow_confirmation_queue")?.count ?? 0;
  const pending = database.get<{ count: number }>("SELECT COUNT(*) AS count FROM workflow_confirmation_queue WHERE confirmation_status = 'pending'")?.count ?? 0;
  const confirmed = database.get<{ count: number }>("SELECT COUNT(*) AS count FROM workflow_confirmation_queue WHERE confirmation_status = 'confirmed'")?.count ?? 0;
  const ignored = database.get<{ count: number }>("SELECT COUNT(*) AS count FROM workflow_confirmation_queue WHERE confirmation_status = 'ignored'")?.count ?? 0;
  const drafted = database.get<{ count: number }>("SELECT COUNT(*) AS count FROM drafts WHERE recommendation_id LIKE 'workflow-confirmation:%'")?.count ?? 0;
  return {
    unclassified_pattern_count: total,
    unclassified_pattern_confirm_rate: rate(confirmed, total),
    unclassified_pattern_draft_rate: rate(drafted, total),
    unclassified_pattern_ignore_rate: rate(ignored, total),
    unknown_to_confirmed_workflow_rate: rate(confirmed, total),
    pending_count: pending,
    confirmed_count: confirmed,
    ignored_count: ignored,
    draft_count: drafted
  };
}
