import { AliasConfig, loadAliases } from "./extractor-config";
import { CommonWorkflowPattern } from "./workflow-pattern";
import { TaxonomyLabel } from "../types";
import { titleForTaskType } from "./naming";

export interface ConstraintStat {
  name: string;
  count: number;
  coverage: number;
}

export interface WorkflowPresentation {
  title: string;
  triggers: string[];
  triggerConfidence: "high" | "low";
  naturalTriggerDescription: string;
  inputRequirements: string[];
  inputConfidence: "high" | "low";
  outputSections: string[];
  constraintHints: string[];
  sampleSummary: string[];
  presentationConfidence: "high" | "low";
  blockingIssues: string[];
  nonBlockingSuggestions: string[];
  needsReviewReasons: string[];
}

const taskTypeTitles: Record<string, string> = {
  "code_quality.code_review": "代码审查工作流",
  "code_quality.security_review": "安全审查工作流",
  "code_quality.accessibility_review": "可访问性审查工作流",
  "code_generation.write_unit_tests": "单元测试生成工作流",
  "code_generation.write_e2e_tests": "端到端测试生成工作流",
  "database.write_sql_query": "SQL 查询生成工作流",
  "git_workflow.write_pr_description": "PR 描述编写工作流",
  "git_workflow.write_release_summary": "发布总结编写工作流",
  "product_pm.analyze_feedback": "用户反馈分析工作流",
  "product_pm.refine_requirement": "需求优化工作流",
  "prompt_engineering.improve_prompt": "提示词优化工作流",
  "education.essay_scoring": "作文评分工作流"
};

const labelNames: Record<string, string> = {
  "code.code_file": "相关代码文件",
  "code.code_diff": "代码变更",
  "code.code_snippet": "代码片段",
  "code.full_repository": "完整仓库上下文",
  "code.module_context": "相关模块上下文",
  "code.stack_trace_related_code": "与堆栈相关的代码",
  "code.shell_command": "Shell 命令",
  "code.sql": "SQL",
  "code.config_snippet": "配置片段",

  "git_context.git_diff": "代码变更",
  "git_context.commit_history": "提交历史",
  "git_context.changelog": "变更记录",

  "database_context.schema": "数据库表结构",
  "database_context.sql_query": "已有 SQL 查询",
  "data_context.metric_definition": "指标口径",
  "data_context.pipeline_config": "数据流水线配置",
  "data_context.dataset": "数据集",

  "runtime_signal.error_log": "错误日志",
  "runtime_signal.stack_trace": "堆栈信息",
  "runtime_signal.test_failure_output": "测试失败输出",
  "runtime_signal.build_output": "构建失败输出",
  "runtime_signal.terminal_output": "终端输出",
  "runtime_signal.profiling_output": "性能分析输出",

  "repo_context.project_structure": "项目结构",
  "repo_context.package_manifest": "依赖配置文件",
  "repo_context.dependency_config": "依赖配置",
  "repo_context.build_config": "构建配置",
  "repo_context.test_config": "测试配置",
  "repo_context.lint_config": "Lint 配置",
  "repo_context.tsconfig": "TypeScript 配置",
  "repo_context.docker_config": "Docker 配置",
  "repo_context.ci_config": "CI 配置",
  "style_context.testing_standard": "测试规范",
  "style_context.coding_standard": "代码规范",
  "style_context.output_format_rule": "输出格式要求",
  "style_context.tone_rule": "语气要求",
  "style_context.language_rule": "语言要求",
  "style_context.audience_rule": "受众要求",

  "product_context.prd": "PRD 或需求说明",
  "product_context.customer_feedback": "用户反馈材料",
  "product_context.feature_request": "功能请求",
  "product_context.design_spec": "设计说明",
  "product_context.roadmap": "路线图",
  "product_context.user_story": "用户故事",
  "product_context.acceptance_criteria": "验收标准",

  "documentation_context.notes": "讨论记录或已有说明",
  "documentation_context.existing_doc": "已有文档",
  "documentation_context.readme": "README",
  "documentation_context.api_doc": "接口文档",
  "documentation_context.adr": "ADR",
  "external_context.web_article": "网页文章",
  "external_context.library_doc": "库文档",
  "external_context.official_doc": "官方文档",
  "external_context.issue_thread": "问题讨论串",
  "external_context.stackoverflow_answer": "Stack Overflow 答案",

  "agent_context.prompt_template": "原始提示词",
  "agent_context.existing_skill": "已有 skill 内容",
  "agent_context.workflow_doc": "已有工作流说明",
  "agent_context.tool_description": "工具说明",

  "education_context.essay_text": "作文原文",
  "education_context.scoring_rubric": "评分标准",
  "education_context.exam_prompt": "题目要求",
  "education_context.grading_standard": "评分细则",
  "ui_context.accessibility_requirement": "可访问性要求",
  "ui_context.screenshot": "截图",
  "ui_context.design_mock": "设计稿",
  "ui_context.css_file": "样式文件",
  "ui_context.component_props": "组件属性",

  "markdown.markdown_sections": "分章节说明",
  "markdown.markdown_bullets": "项目符号列表",
  "markdown.markdown_table": "Markdown 表格",
  "structured_data.json": "JSON",
  "structured_data.yaml": "YAML",
  "structured_data.csv": "CSV",
  "list.severity_list": "严重程度列表",
  "list.priority_list": "优先级列表",
  "list.issue_list": "问题列表",
  "list.step_list": "步骤列表",
  "document_structure.skill_md_sections": "Skill MD 章节",
  "document_structure.test_case_template": "测试用例模板",
  "document_structure.release_note_sections": "发布说明章节",
  "document_structure.prd_sections": "PRD 章节"
};

const outputGoalSections: Record<string, string[]> = {
  "analysis_report.review_report": ["总体判断", "主要发现", "影响", "建议"],
  "analysis_report.security_findings": ["总体风险", "安全发现", "影响范围", "修复建议"],
  "analysis_report.accessibility_findings": ["总体判断", "可访问性问题", "用户影响", "修复建议"],
  "analysis_report.tradeoff_analysis": ["结论", "对比维度", "方案优劣", "推荐方向"],
  "code_artifact.unit_test_file": ["测试目标", "测试用例", "覆盖的边界条件", "运行方式"],
  "code_artifact.e2e_test_file": ["测试目标", "用户流程", "断言", "运行方式"],
  "code_artifact.implementation_patch": ["修改目标", "关键改动", "风险", "验证方式"],
  "code_artifact.source_code": ["实现目标", "关键逻辑", "边界处理", "验证方式"],
  "data_artifact.sql_query": ["查询目的", "SQL", "口径说明", "验证方式"],
  "product_artifact.feedback_summary": ["总体结论", "主题归类", "用户痛点", "下一步建议"],
  "product_artifact.prd": ["背景", "目标用户", "需求说明", "验收标准", "风险和待确认问题"],
  "documentation_artifact.pr_description": ["变更摘要", "测试情况", "风险", "检查清单"],
  "documentation_artifact.release_notes": ["发布摘要", "新增内容", "修复内容", "风险和注意事项"],
  "agent_artifact.prompt_template": ["不清楚的地方", "需要补充的上下文", "可合理假设的信息", "正式任务提示词"],
  "education_artifact.score_report": ["总分", "档位判断", "评分依据", "扣分原因", "修改建议"]
};

const constraintNames: Record<string, string> = {
  rank_by_severity: "按严重程度从高到低排列",
  include_fix_suggestions: "每个关键问题都给出可执行建议",
  include_risks: "说明风险和影响",
  include_tests: "说明测试或验证情况",
  cite_sources: "标注信息来源",
  preserve_privacy: "避免泄露隐私信息",
  clarify_assumptions: "说明关键假设",
  include_actionable_questions: "给出可执行问题或下一步",
  include_output_format: "明确输出格式",
  score_by_rubric: "严格对照评分标准说明依据",
  evaluate_content_grammar_coherence: "分别评估内容、语言和连贯性",
  use_five_band_scale: "使用五档评分标准",
  preserve_exam_standard: "保留考试评分语境",
  follow_existing_style: "遵循现有风格",
  use_markdown: "使用 Markdown 组织结果"
};

const broadTriggerPhrases = new Set([
  "生成", "输出", "分析", "总结", "处理", "任务", "材料", "内容", "结果", "建议", "以下", "这个", "帮我", "请"
]);

export const taskTypeExamples: Record<string, { input: string; output: string }> = {
  "code_quality.code_review": {
    input: "请 review 这段 diff，重点看正确性、边界条件和潜在 bug。",
    output: [
      "**总体判断**：这次变更整体方向可行，但有一个边界条件风险。",
      "",
      "**主要发现**：",
      "- 高：当输入为空数组时会返回错误结果。",
      "",
      "**影响**：可能导致空状态页面展示异常。",
      "",
      "**建议**：补充分支判断，并增加空数组测试。"
    ].join("\n")
  }
};

function labelKey(label: TaxonomyLabel): string {
  return `${label.category}.${label.subtype}`;
}

function splitWords(value: string): string {
  return value.replace(/^general_/, "").split("_").filter(Boolean).join(" ");
}

export function titleForWorkflow(taskType: string): string {
  if (taskTypeTitles[taskType]) return taskTypeTitles[taskType];
  const readable = titleForTaskType(taskType);
  return readable;
}

export function readableLabel(label: TaxonomyLabel): string {
  const key = labelKey(label);
  if (labelNames[key]) return labelNames[key];
  if (key === "unknown.other" || label.category === "unknown" || label.subtype === "other") return "";
  return splitWords(label.subtype);
}

export function labelReadConfidence(label: TaxonomyLabel): "high" | "low" {
  const key = labelKey(label);
  if (labelNames[key]) return "high";
  if (key === "unknown.other" || label.category === "unknown" || label.subtype === "other") return "low";
  return "low";
}

export function sectionsForOutputGoal(outputGoal: TaxonomyLabel): string[] {
  return outputGoalSections[labelKey(outputGoal)] ?? ["总体结果", "关键发现", "建议", "需要确认的信息"];
}

export function outputSectionsConfidence(outputGoal: TaxonomyLabel): "high" | "low" {
  return outputGoalSections[labelKey(outputGoal)] ? "high" : "low";
}

function readableConstraint(name: string): string {
  return constraintNames[name] ?? "";
}

export function topConstraintHints(stats: ConstraintStat[] | undefined, constraints: string[] = []): string[] {
  const source = stats?.length
    ? stats
    : constraints.map((name) => ({ name, count: 1, coverage: 1 }));
  return source
    .filter((item) => readableConstraint(item.name))
    .sort((a, b) => {
      if (b.coverage !== a.coverage) return b.coverage - a.coverage;
      if (b.count !== a.count) return b.count - a.count;
      return readableConstraint(b.name).localeCompare(readableConstraint(a.name), "zh-Hans-CN");
    })
    .slice(0, 3)
    .map((item) => readableConstraint(item.name));
}

function isShortAlias(alias: string): boolean {
  const chineseChars = alias.match(/[\u4e00-\u9fa5]/g)?.length ?? 0;
  if (chineseChars > 0) return chineseChars < 3;
  return alias.trim().split(/\s+/).filter(Boolean).length < 2;
}

function isBroadTrigger(alias: string): boolean {
  return broadTriggerPhrases.has(alias.trim());
}

export function hasStrongConflict(alias: string, currentTaskType: string, aliasesByTaskType: Record<string, string[]>): boolean {
  const normalized = alias.toLowerCase();
  const short = isShortAlias(alias);
  const matches = Object.entries(aliasesByTaskType)
    .filter(([, aliases]) => aliases.some((candidate) => {
      const lower = candidate.toLowerCase();
      return short ? lower === normalized : lower.includes(normalized) || normalized.includes(lower);
    }))
    .map(([taskType]) => taskType);
  const unique = [...new Set(matches)];
  if (unique.length <= 1) return false;
  if (short) return true;
  return !unique.includes(currentTaskType);
}

function aliasCount(alias: string, prompts: string[]): number {
  const normalized = alias.toLowerCase();
  return prompts.reduce((total, prompt) => {
    const text = prompt.toLowerCase();
    let count = 0;
    let index = text.indexOf(normalized);
    while (index !== -1) {
      count += 1;
      index = text.indexOf(normalized, index + normalized.length);
    }
    return total + count;
  }, 0);
}

export function selectTriggerAliases(input: {
  taskType: string;
  prompts: string[];
  aliasesByTaskType: Record<string, string[]>;
}): { triggers: string[]; confidence: "high" | "low" } {
  const aliases = input.aliasesByTaskType[input.taskType] ?? [];
  const sampleCount = input.prompts.length;
  const scored = aliases
    .map((alias) => {
      const promptHits = input.prompts.filter((prompt) => prompt.toLowerCase().includes(alias.toLowerCase())).length;
      return {
        alias,
        coverage: sampleCount === 0 ? 0 : promptHits / sampleCount,
        count: aliasCount(alias, input.prompts)
      };
    })
    .filter((item) => !isBroadTrigger(item.alias))
    .filter((item) => !hasStrongConflict(item.alias, input.taskType, input.aliasesByTaskType))
    .filter((item) => sampleCount < 5 ? item.count > 0 : item.coverage >= 0.5 && item.count >= 2)
    .sort((a, b) => b.coverage - a.coverage || b.count - a.count || b.alias.length - a.alias.length);
  return {
    triggers: scored.slice(0, 5).map((item) => item.alias),
    confidence: sampleCount >= 5 && scored.some((item) => item.coverage >= 0.5 && item.count >= 2) ? "high" : "low"
  };
}

export function aliasMapFromConfig(config: AliasConfig = loadAliases()): Record<string, string[]> {
  return config.task_type;
}

export function buildWorkflowPresentation(input: {
  taskType: string;
  commonPattern: CommonWorkflowPattern;
  prompts: string[];
  reusabilityScore?: number | null;
  aliasesByTaskType?: Record<string, string[]>;
  constraintStats?: ConstraintStat[];
}): WorkflowPresentation {
  const aliasesByTaskType = input.aliasesByTaskType ?? aliasMapFromConfig();
  const title = titleForWorkflow(input.taskType);
  const selected = selectTriggerAliases({ taskType: input.taskType, prompts: input.prompts, aliasesByTaskType });
  const inputRequirements = [...new Set(input.commonPattern.input_dependencies.map(readableLabel).filter(Boolean))];
  const inputConfidence = input.commonPattern.input_dependencies.every((item) => labelReadConfidence(item) === "high") && inputRequirements.length > 0 ? "high" : "low";
  const outputSections = sectionsForOutputGoal(input.commonPattern.output_goal);
  const constraintHints = topConstraintHints(input.constraintStats, input.commonPattern.constraints);
  const blockingIssues: string[] = [];
  const nonBlockingSuggestions: string[] = [];

  if (title === "重复任务工作流") blockingIssues.push("title_fallback");
  if (inputRequirements.length === 0) blockingIssues.push("empty_input_requirements");
  if (selected.confidence === "low") blockingIssues.push("low_confidence_triggers");
  if (outputSections.length < 3) blockingIssues.push("output_sections_too_short");
  if ((input.reusabilityScore ?? 1) < 0.7) blockingIssues.push("low_reusability_score");
  if (outputSectionsConfidence(input.commonPattern.output_goal) === "low") nonBlockingSuggestions.push("output_sections_fallback");
  if (!taskTypeExamples[input.taskType]) nonBlockingSuggestions.push("missing_examples");

  const naturalTriggerDescription = selected.triggers.length > 0
    ? `当用户提到 ${selected.triggers.slice(0, 3).join("、")} 等表达，并提供相应材料时使用。`
    : "当用户明确要求保存或复用这类重复工作流时使用，触发词仍需人工核对。";
  const sampleSummary = [
    `常见动作：${selected.triggers.slice(0, 3).join("、") || "待核对"}`,
    `常见对象：${inputRequirements.join("、") || "尚未识别稳定输入"}`,
    `常见约束：${constraintHints.join("、") || "暂无稳定额外要求"}`
  ];
  const presentationConfidence = blockingIssues.length === 0 ? "high" : "low";

  return {
    title,
    triggers: selected.triggers,
    triggerConfidence: selected.confidence,
    naturalTriggerDescription,
    inputRequirements,
    inputConfidence,
    outputSections,
    constraintHints,
    sampleSummary,
    presentationConfidence,
    blockingIssues,
    nonBlockingSuggestions,
    needsReviewReasons: blockingIssues
  };
}
