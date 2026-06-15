import { db } from "../core/db";
import { buildSkillFromLastTask, buildSkillFromRecommendation, SkillBuilderStartResult } from "../core/skill-builder";
import { hasFlag, optionValue, printResult } from "../core/output";

function renderTemplate(result: SkillBuilderStartResult): string {
  if (result.status !== "needs_confirmation" || !result.template) return result.message;
  const template = result.template;
  const issueLabels: Record<string, string> = {
    purpose_too_generic: "用途描述可能过泛",
    inputs_suspicious: "输入材料可能识别错误",
    output_contains_tool_text: "输出格式可能混入了工具命令",
    topic_low_match: "找到的相关内容较少",
    input_from_default_needs_review: "输入材料来自默认模板，建议核对",
    template_too_generic: "模板内容还不够具体，建议核对用途、输入和输出"
  };
  return [
    result.message,
    "",
    `Builder ID: ${result.builder_id}`,
    result.topic ? `Topic: ${result.topic}` : "",
    result.confidence === "low" ? "这份模板需要你重点核对。" : "这份模板看起来比较稳定。",
    ...(result.issues?.length ? ["", "问题：", ...result.issues.map((issue) => `- ${issueLabels[issue] ?? issue}`)] : []),
    result.refinement ? `语义增强：${result.refinement.mode}，置信度 ${result.refinement.confidence}` : "",
    ...(result.refinement?.review_notes.length ? ["说明：", ...result.refinement.review_notes.map((item) => `- ${item}`)] : []),
    "",
    "Purpose",
    template.purpose,
    "",
    "Triggers",
    "Use when:",
    ...template.triggers.use_when.map((item) => `- ${item}`),
    "Do not use when:",
    ...template.triggers.do_not_use_when.map((item) => `- ${item}`),
    "",
    "Inputs",
    ...(template.inputs.length ? template.inputs.map((item) => `- ${item}`) : ["- 需要补充"]),
    "",
    "Process",
    ...template.process.map((item, index) => `${index + 1}. ${item}`),
    "",
    "Output",
    ...(template.output.length ? template.output.map((item) => `- ${item}`) : ["- 需要补充"]),
    "",
    "Examples",
    ...(template.examples.length ? template.examples.map((item) => `输入：${item.input}\n输出：${item.output}`) : ["- 建议补充真实示例"]),
    "",
    `缺失字段：${result.missing_fields?.join("、") || "无"}`,
    "",
    "操作：",
    ...(result.actions ?? []).map((action) => `- ${action.label}: ${action.command}`),
    "你可以直接确认，也可以带修改内容确认：",
    `skillsense build-skill-confirm ${result.builder_id} --purpose "..." --inputs "..." --output "..." --json`,
    "也支持 --name / --use-when / --do-not-use-when / --process / --examples。"
  ].join("\n");
}

export async function runBuildSkill(args: string[]): Promise<void> {
  const json = hasFlag(args, "--json");
  if (hasFlag(args, "--help") || hasFlag(args, "-h")) {
    printResult(`Usage:
  skillsense build-skill --last [--topic <topic>] [--no-ai] [--json]
  skillsense build-skill --recommendation <recommendation_id> [--json]

Use --topic when the user wants to save the workflow around a specific subject from recent context.`, false);
    return;
  }
  const recommendationId = optionValue(args, "--recommendation");
  const topic = optionValue(args, "--topic");
  if (!hasFlag(args, "--last") && !recommendationId) {
    printResult({ status: "unsupported", message: "请使用 build-skill --last 或 build-skill --recommendation <id>。" }, json);
    return;
  }
  const database = db();
  database.init();
  const result = recommendationId
    ? buildSkillFromRecommendation(database, recommendationId)
    : await buildSkillFromLastTask(database, { disableAi: hasFlag(args, "--no-ai"), topic });
  if (json) {
    printResult(result, true);
    return;
  }
  printResult(renderTemplate(result), false);
}
