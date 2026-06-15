import { db } from "../core/db";
import { listInboxWithConfirmations } from "../core/inbox";
import { companionCommand } from "../core/companion-command";
import { hasFlag, printResult } from "../core/output";

function readableUncertaintyReasons(reasons: string[] | undefined): string[] {
  const map: Record<string, string> = {
    title_fallback: "标题还不够具体",
    empty_input_requirements: "稳定输入材料还没识别出来",
    low_confidence_triggers: "触发场景还不够稳定",
    output_sections_too_short: "输出章节还不够完整",
    low_reusability_score: "复用性证据还不够强",
    output_sections_fallback: "输出章节还比较通用",
    missing_examples: "还缺少真实示例",
    needs_user_confirmation: "需要用户先确认用途和触发场景",
    single_sample: "目前只有单个样本"
  };
  return [...new Set((reasons ?? []).map((reason) => map[reason]).filter(Boolean))];
}

function safeParseReasons(value: string | null | undefined): string[] {
  if (!value) return [];
  try {
    const parsed = JSON.parse(value) as unknown;
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === "string") : [];
  } catch {
    return [];
  }
}

function renderRecommendationSection(title: string, items: ReturnType<typeof listInboxWithConfirmations>["recommendations"], reviewMode: boolean): void {
  if (items.length === 0) return;
  process.stdout.write(`${title} ${items.length} 条\n\n`);
  items.forEach((item, index) => {
    process.stdout.write(`${index + 1}. ${item.title}\n`);
    process.stdout.write(`   ID: ${item.id}\n`);
    process.stdout.write(`   过去 7 天出现 ${item.raw_count} 次\n`);
    process.stdout.write(`   ${item.high_quality_count} 次为高质量完成\n`);
    process.stdout.write(`   优先级：${item.priority}\n`);
    process.stdout.write(`   推荐理由：${item.reason}\n`);
    if (item.presentation) {
      const summary = item.presentation.sampleSummary ?? [];
      if (summary.length > 0) process.stdout.write(`   样本摘要：${summary.join("；")}\n`);
      process.stdout.write(`   输入要求：${item.presentation.inputRequirements.join("、") || "建议核对"}\n`);
      process.stdout.write(`   输出章节：${item.presentation.outputSections.join("、") || "建议核对"}\n`);
      process.stdout.write(`   触发词：${item.presentation.triggerConfidence === "low" ? "建议核对" : item.presentation.triggers.join("、") || "建议核对"}\n`);
      if (reviewMode) {
        const uncertaintyReasons = readableUncertaintyReasons([
          ...(item.presentation?.needsReviewReasons ?? []),
          ...safeParseReasons(item.confirmation_issues_json)
        ]);
        process.stdout.write(`   需要确认：${uncertaintyReasons.join("、") || "用途、触发场景、输入要求或输出形式还不够稳定"}\n`);
      }
    }
    process.stdout.write("   操作：\n");
    for (const action of item.actions ?? []) process.stdout.write(`   - ${action.label}: ${action.command}\n`);
    process.stdout.write("\n");
  });
}

export function runInbox(args: string[]): void {
  const database = db();
  database.init();
  const json = hasFlag(args, "--json");
  const includeObserving = hasFlag(args, "--include-observing");
  const { recommendations: items, observing_workflows: observingWorkflows, observing_count } = listInboxWithConfirmations(database, includeObserving);
  if (json) {
    printResult({
      count: items.length,
      recommendations: items,
      observing_workflow_count: observingWorkflows.length,
      observing_workflows: observingWorkflows,
      observing_count
    }, true);
    return;
  }
  if (items.length === 0 && observingWorkflows.length === 0) {
    process.stdout.write("暂无待处理推荐。\n");
    return;
  }
  if (observingWorkflows.length > 0) {
    process.stdout.write(`观察中 ${observingWorkflows.length} 条\n\n`);
    observingWorkflows.forEach((item, index) => {
      process.stdout.write(`${index + 1}. ${item.title}\n`);
      process.stdout.write(`   最近出现 ${item.count} 次\n`);
      process.stdout.write(`   ${item.message}\n`);
      process.stdout.write("   操作：\n");
      for (const action of item.actions) process.stdout.write(`   - ${action.label}: ${action.command}\n`);
      process.stdout.write("\n");
    });
  }
  if (items.length === 0) return;
  const reviewItems = items.filter((item) => item.presentation_confidence === "low" || item.presentation?.presentationConfidence === "low");
  const pendingItems = items.filter((item) => !(item.presentation_confidence === "low" || item.presentation?.presentationConfidence === "low"));
  renderRecommendationSection("待处理推荐", pendingItems, false);
  renderRecommendationSection("需要确认的推荐", reviewItems, true);
  if (!includeObserving && observing_count > 0) {
    process.stdout.write(`另有 ${observing_count} 条低优先级观察项，可运行 ${companionCommand("inbox --include-observing")} 查看。\n`);
  }
}
