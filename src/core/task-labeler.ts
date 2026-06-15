import { TaskLabels, TaskSample, TaxonomyLabel } from "../types";

function label(category: string, subtype: string): TaxonomyLabel {
  return { category, subtype };
}

function labelText(item: TaxonomyLabel): string {
  return `${item.category}.${item.subtype}`;
}

const legacyTaskMap: Record<string, TaskLabels["task_type"]> = {
  code_review: label("code_quality", "code_review"),
  test_generation: label("code_generation", "write_unit_tests"),
  docs_generation: label("documentation", "write_usage_guide"),
  refactor: label("refactoring", "refactor_module"),
  debug: label("debugging", "diagnose_error"),
  broad_coding: label("unknown", "other")
};

function outputGoalFor(taskType: TaxonomyLabel): TaxonomyLabel {
  if (taskType.category === "code_quality") return label("analysis_report", "review_report");
  if (taskType.category === "code_generation" && taskType.subtype.includes("test")) return label("code_artifact", "unit_test_file");
  if (taskType.category === "documentation") return label("documentation_artifact", "usage_guide");
  if (taskType.category === "refactoring") return label("code_artifact", "refactored_code");
  if (taskType.category === "debugging") return label("debugging_artifact", "root_cause");
  return label("unknown", "other");
}

export function extractTaskLabels(sample: TaskSample): TaskLabels {
  const taskType = sample.task_labels?.task_type ?? legacyTaskMap[sample.task_type] ?? label("unknown", "other");
  const outputFormats: TaxonomyLabel[] = sample.task_labels?.output_formats ?? [];
  if (sample.has_output_format) {
    outputFormats.push(label("markdown", "markdown_bullets"));
    if (taskType.category === "code_quality") outputFormats.push(label("list", "severity_list"));
    if (taskType.category === "code_generation") outputFormats.push(label("markdown", "markdown_code_blocks"));
  }

  const inputDependencies = sample.task_labels?.input_dependencies ?? [];
  if (taskType.category === "code_quality") inputDependencies.push(label("code", "code_diff"));
  if (taskType.category === "code_generation") inputDependencies.push(label("code", "code_file"), label("repo_context", "test_config"));
  if (taskType.category === "documentation") inputDependencies.push(label("code", "module_context"));
  if (taskType.category === "refactoring") inputDependencies.push(label("code", "code_file"), label("repo_context", "project_structure"));
  if (taskType.category === "debugging") inputDependencies.push(label("runtime_signal", "error_log"), label("code", "stack_trace_related_code"));

  const toolBehaviors = sample.task_labels?.tool_behaviors ?? [];
  if (sample.used_tools) toolBehaviors.push(label("read", "inspect_repo"));
  if (sample.wrote_files || sample.produced_output) toolBehaviors.push(label("write", taskType.category === "code_generation" ? "create_test" : "write_file"));
  if (sample.ran_commands) toolBehaviors.push(label("execute", "run_tests"));

  const fixedContexts = sample.task_labels?.fixed_contexts ?? [];
  if (sample.has_context) fixedContexts.push(label("project_context", "repo_convention"));
  if (sample.has_output_format) fixedContexts.push(label("output_constraint", "output_format_rule"));

  return {
    task_type: taskType,
    input_dependencies: dedupe(inputDependencies),
    output_goal: sample.task_labels?.output_goal ?? outputGoalFor(taskType),
    output_formats: dedupe(outputFormats),
    tool_behaviors: dedupe(toolBehaviors),
    fixed_contexts: dedupe(fixedContexts)
  };
}

function dedupe(items: TaxonomyLabel[]): TaxonomyLabel[] {
  const seen = new Set<string>();
  return items.filter((item) => {
    const key = labelText(item);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export function extractConstraints(sample: TaskSample, labels: TaskLabels): string[] {
  const constraints: string[] = [];
  if (labels.output_formats.some((item) => item.subtype === "severity_list")) {
    constraints.push("rank_by_severity", "include_fix_suggestions");
  }
  if (labels.output_formats.some((item) => item.category === "markdown")) constraints.push("use_markdown");
  if (labels.fixed_contexts.some((item) => item.subtype === "repo_convention")) constraints.push("follow_existing_style");
  if (sample.task_type === "refactor") constraints.push("do_not_change_public_api");
  return [...new Set(constraints)];
}

export function generateSummaries(labels: TaskLabels): Pick<TaskSample, "task_summary" | "input_summary" | "output_summary"> {
  return {
    task_summary: `${labelText(labels.task_type)} task producing ${labelText(labels.output_goal)}.`,
    input_summary: labels.input_dependencies.length > 0
      ? `Uses ${labels.input_dependencies.map(labelText).join(", ")} as input with ${labels.fixed_contexts.map(labelText).join(", ") || "no fixed context"}.`
      : "Uses no stable input dependency.",
    output_summary: `Outputs ${labelText(labels.output_goal)} as ${labels.output_formats.map(labelText).join(", ") || "unknown format"}.`
  };
}

export function enrichTaskSample(sample: TaskSample): TaskSample {
  const labels = extractTaskLabels(sample);
  const summaries = generateSummaries(labels);
  const constraints = sample.constraints ?? extractConstraints(sample, labels);
  return {
    ...sample,
    wrote_files: sample.wrote_files ?? sample.produced_output,
    ran_commands: sample.ran_commands ?? false,
    task_labels: labels,
    constraints,
    ...summaries
  };
}
