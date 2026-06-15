import { db } from "../core/db";
import { hasFlag, printResult } from "../core/output";
import { workflowConfirmationMetrics } from "../core/workflow-metrics";

export function runMetrics(args: string[]): void {
  const json = hasFlag(args, "--json");
  const database = db();
  database.init();
  const metrics = workflowConfirmationMetrics(database);
  if (json) {
    printResult(metrics, true);
    return;
  }
  process.stdout.write("需要确认的工作流指标\n\n");
  process.stdout.write(`累计发现：${metrics.unclassified_pattern_count} 个\n`);
  process.stdout.write(`等待确认：${metrics.pending_count} 个\n`);
  process.stdout.write(`已确认：${metrics.confirmed_count} 个\n`);
  process.stdout.write(`已生成草稿：${metrics.draft_count} 个\n`);
  process.stdout.write(`不再提示：${metrics.ignored_count} 个\n`);
  process.stdout.write(`确认率：${(metrics.unclassified_pattern_confirm_rate * 100).toFixed(1)}%\n`);
  process.stdout.write(`草稿生成率：${(metrics.unclassified_pattern_draft_rate * 100).toFixed(1)}%\n`);
  process.stdout.write(`不再提示率：${(metrics.unclassified_pattern_ignore_rate * 100).toFixed(1)}%\n`);
}
