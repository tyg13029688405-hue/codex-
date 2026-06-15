import { Confidence, TaskLabels, TaxonomyLabel } from "../types";
import { labelsToStringSet, parseLabel } from "./labels";
import { loadAliases, loadConstraintLexicon, loadOutputGoalMap } from "./extractor-config";

export interface RawPromptInput {
  case_id?: string;
  raw_user_prompt_zh: string;
  raw_assistant_summary?: string;
  raw_tool_events?: string;
}

export interface RawExtractionResult {
  task_type: TaxonomyLabel;
  input_dependencies: TaxonomyLabel[];
  output_goal: TaxonomyLabel;
  output_formats: TaxonomyLabel[];
  constraints: string[];
  tool_behaviors: TaxonomyLabel[];
  fixed_contexts: TaxonomyLabel[];
  task_summary: string;
  input_summary: string;
  output_summary: string;
  completion_confidence: Confidence;
  quality_score: number;
  task_labels: TaskLabels;
}

function l(category: string, subtype: string): TaxonomyLabel {
  return { category, subtype };
}

function includesAny(text: string, words: string[]): boolean {
  return words.some((word) => text.includes(word.toLowerCase()));
}

function dedupeLabels(labels: TaxonomyLabel[]): TaxonomyLabel[] {
  const seen = new Set<string>();
  return labels.filter((label) => {
    const key = `${label.category}.${label.subtype}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function addMappedLabels(target: TaxonomyLabel[], map: Record<string, string[]>, text: string): void {
  for (const [label, aliases] of Object.entries(map)) {
    if (includesAny(text, aliases)) target.push(parseLabel(label));
  }
}

function matchedLabels(map: Record<string, string[]>, text: string): string[] {
  const hits: string[] = [];
  for (const [label, aliases] of Object.entries(map)) {
    if (includesAny(text, aliases)) hits.push(label);
  }
  return hits;
}

function dedupe(items: string[]): string[] {
  return [...new Set(items.filter(Boolean))];
}

export function extractRawPrompt(input: RawPromptInput): RawExtractionResult {
  const text = `${input.raw_user_prompt_zh || ""}\n${input.raw_assistant_summary || ""}\n${input.raw_tool_events || ""}`.toLowerCase();
  const prompt = input.raw_user_prompt_zh || "";
  const aliases = loadAliases();
  const outputGoalMap = loadOutputGoalMap();
  const constraintLexicon = loadConstraintLexicon();
  let taskType = l("unknown", "other");
  let outputGoal = l("unknown", "other");
  const inputs: TaxonomyLabel[] = [];
  const formats: TaxonomyLabel[] = [];
  const tools: TaxonomyLabel[] = [];
  const fixed: TaxonomyLabel[] = [];
  const constraints: string[] = [];

  const taskHits = matchedLabels(aliases.task_type, text);
  if (taskHits.length > 0) taskType = parseLabel(taskHits[0]);

  if (includesAny(text, ["review", "审查", "检查代码", "代码质量"])) {
    taskType = l("code_quality", "code_review");
    outputGoal = l("analysis_report", "review_report");
  }
  if (includesAny(text, ["安全", "security", "漏洞", "secret", "敏感"]) && !includesAny(text, ["不要看安全", "不看安全"])) {
    taskType = l("code_quality", "security_review");
    outputGoal = l("analysis_report", "security_findings");
  }
  if (includesAny(text, ["accessibility", "无障碍", "a11y"])) {
    taskType = l("code_quality", "accessibility_review");
    outputGoal = l("analysis_report", "accessibility_findings");
  }
  if (includesAny(text, ["测试集", "test set", "测试场景", "test scenarios"])) {
    taskType = l("product_pm", "write_test_scenarios");
    outputGoal = l("product_artifact", "test_scenarios");
  } else if (includesAny(text, ["测试", "unit test", "单元测试"])) {
    taskType = l("code_generation", "write_unit_tests");
    outputGoal = l("code_artifact", "unit_test_file");
  }
  if (includesAny(text, ["e2e", "端到端"])) {
    taskType = l("code_generation", "write_e2e_tests");
    outputGoal = l("code_artifact", "e2e_test_file");
  }
  if (includesAny(text, ["debug", "排查", "定位", "修复 bug", "bug 的根因", "报错了", "失败了"])) {
    taskType = includesAny(text, ["修复", "fix"]) ? l("debugging", "fix_bug") : l("debugging", "diagnose_error");
    outputGoal = includesAny(text, ["修复", "fix"]) ? l("debugging_artifact", "fix_plan") : l("debugging_artifact", "root_cause");
  }
  if (includesAny(text, ["构建失败", "build failure", "npm error", "npx"])) {
    taskType = l("debugging", "investigate_build_failure");
    outputGoal = l("debugging_artifact", "root_cause");
  }
  if (includesAny(text, ["线上", "runtime", "webhook handler", "stack trace"])) {
    taskType = l("debugging", "investigate_runtime_issue");
    outputGoal = l("debugging_artifact", "root_cause");
  }
  if (includesAny(text, ["重构", "refactor"]) && !includesAny(text, ["不要重构", "不重构"])) {
    taskType = l("refactoring", "refactor_module");
    outputGoal = l("code_artifact", "refactored_code");
  }
  if (includesAny(text, ["sql", "查询"])) {
    taskType = l("database", "write_sql_query");
    outputGoal = l("data_artifact", "sql_query");
  }
  if (includesAny(text, ["dockerfile", "multi-stage", "镜像"])) {
    taskType = l("devops_ci", "fix_dockerfile");
    outputGoal = l("code_artifact", "config_file");
  }
  if (includesAny(text, ["github actions", "ci 日志", "build 失败", "构建失败"]) && !includesAny(text, ["dockerfile", "multi-stage", "镜像"])) {
    taskType = l("debugging", "investigate_build_failure");
    outputGoal = l("debugging_artifact", "root_cause");
  }
  if (includesAny(text, ["homebrew", "新的 mac", "开发环境", "安装哪些开发环境", "codex cli", "python"])) {
    taskType = l("devops_ci", "configure_env");
    outputGoal = includesAny(text, ["安装 homebrew", "安装 homebrew、"]) ? l("planning_artifact", "implementation_steps") : l("planning_artifact", "task_plan");
  }
  if (includesAny(text, ["npx", "安装 agent reach", "skills add", "install this pet"])) {
    taskType = includesAny(text, ["install this pet", "版本冲突", "冲突"]) ? l("dependency_management", "resolve_version_conflict") : l("dependency_management", "upgrade_dependency");
    outputGoal = includesAny(text, ["install this pet"]) ? l("debugging_artifact", "root_cause") : l("debugging_artifact", "fix_plan");
  }
  if (includesAny(text, ["版本冲突", "breaking change", "lockfile"])) {
    taskType = l("dependency_management", "resolve_version_conflict");
    outputGoal = l("debugging_artifact", "fix_plan");
  }
  if (includesAny(text, ["升级依赖", "upgrade dependency"])) {
    taskType = l("dependency_management", "upgrade_dependency");
    outputGoal = l("debugging_artifact", "fix_plan");
  }
  if (includesAny(text, ["响应式", "手机宽度", "viewport", "移动端"])) {
    taskType = l("frontend_ui", "fix_responsive_design");
    outputGoal = l("code_artifact", "implementation_patch");
  }
  if (includesAny(text, ["react modal", "组件做无障碍", "无障碍 review"])) {
    taskType = l("code_quality", "accessibility_review");
    outputGoal = l("analysis_report", "accessibility_findings");
  }
  if (includesAny(text, ["pr 描述", "pr description"])) {
    taskType = l("git_workflow", "write_pr_description");
    outputGoal = l("documentation_artifact", "pr_description");
  }
  if (includesAny(text, ["release notes", "commit 历史", "合并的 pr"])) {
    taskType = l("git_workflow", "write_release_summary");
    outputGoal = l("documentation_artifact", "release_notes");
  }
  if (includesAny(text, ["profile", "响应慢", "瓶颈"])) {
    taskType = l("performance", "profile_performance");
    outputGoal = l("analysis_report", "performance_analysis");
  }
  if (includesAny(text, ["旧版 api", "新版 api", "迁移"])) {
    taskType = l("code_migration", "migrate_api_version");
    outputGoal = l("code_artifact", "implementation_patch");
  }
  if (includesAny(text, ["etl", "pipeline", "重复记录"])) {
    taskType = l("data_pipeline", "debug_pipeline");
    outputGoal = l("debugging_artifact", "root_cause");
  }
  if (includesAny(text, ["prompt", "提示词"]) && includesAny(text, ["优化", "改进", "改写"])) {
    taskType = l("prompt_engineering", "improve_prompt");
    outputGoal = l("agent_artifact", "prompt_template");
  }
  if (includesAny(text, ["转换成适合 codex 使用的 skills", "创建 skill", "生成 skill", "skill.md", "沉淀成 skill"])) {
    taskType = l("agent_workflow", "create_skill");
    outputGoal = l("agent_artifact", "skill_md");
  }
  if (includesAny(text, ["skill 没有自动触发", "description 是否太模糊"])) {
    taskType = l("agent_workflow", "improve_skill");
    outputGoal = l("agent_artifact", "skill_md");
  }
  if (includesAny(text, ["访问权限", "可用 channel", "哪些能用", "需要配置"])) {
    taskType = l("agent_workflow", "debug_agent_behavior");
    outputGoal = l("analysis_report", "review_report");
  }
  if (includesAny(text, ["相似度", "taxonomy", "聚类", "任务判断", "workflow pattern"])) {
    taskType = l("agent_workflow", "design_tool_usage");
    outputGoal = l("planning_artifact", "technical_plan");
  }
  if (includesAny(text, ["产品经理", "求职", "需求是否真实", "痛点", "用户反馈"])) {
    taskType = l("product_pm", "analyze_feedback");
    outputGoal = includesAny(text, ["需求是否真实", "是否能解决", "验证这个需求"]) ? l("analysis_report", "tradeoff_analysis") : l("product_artifact", "feedback_summary");
  }
  if (includesAny(text, ["prd"]) && includesAny(text, ["不明确", "确认", "开发前", "review", "审查", "更新成完整版本", "完整版本"])) {
    taskType = l("product_pm", "refine_requirement");
    outputGoal = includesAny(text, ["更新成完整版本", "写成完整版本"]) ? l("product_artifact", "prd") : l("analysis_report", "review_report");
  }
  if (includesAny(text, ["测试集验证", "golden test set"])) {
    taskType = l("product_pm", "write_test_scenarios");
    outputGoal = l("product_artifact", "test_scenarios");
  }
  if (includesAny(text, ["发布", "launch"])) {
    taskType = l("product_pm", "create_launch_plan");
    outputGoal = l("planning_artifact", "launch_plan");
  }
  if (includesAny(text, ["剪辑节奏", "脚本"])) {
    taskType = l("product_pm", "create_launch_plan");
    outputGoal = l("planning_artifact", "implementation_steps");
  }
  if (includesAny(text, ["翻译", "洞察", "哪个方向切入", "evaluate", "tradeoff"])) {
    taskType = l("research", "evaluate_tradeoff");
    outputGoal = includesAny(text, ["计划", "task plan"]) ? l("planning_artifact", "task_plan") : l("analysis_report", "tradeoff_analysis");
  }
  if (includesAny(text, ["帮我写代码", "写代码，越快越好"])) {
    taskType = l("code_generation", "write_feature");
    outputGoal = l("code_artifact", "source_code");
  }
  if (includesAny(text, ["优化一下这个项目", "哪里都可以优化"])) {
    taskType = l("research", "evaluate_tradeoff");
    outputGoal = l("planning_artifact", "task_plan");
  }
  if (includesAny(text, ["这个修复还是不对", "不对，还是报错", "撤掉", "重新来一遍"])) {
    taskType = l("debugging", "fix_bug");
    outputGoal = l("code_artifact", "implementation_patch");
  }
  if (includesAny(text, ["最小修改方案", "改完后运行", "修复方案和验证步骤"])) {
    if (taskType.category === "debugging" && taskType.subtype === "fix_bug") outputGoal = l("code_artifact", "implementation_patch");
  }
  if (includesAny(text, ["交互和视觉一致性", "视觉一致性"])) {
    taskType = l("frontend_ui", "implement_ui");
    outputGoal = l("analysis_report", "review_report");
  }

  const mappedGoal = outputGoalMap[`${taskType.category}.${taskType.subtype}`];
  if (outputGoal.category === "unknown" && mappedGoal) outputGoal = parseLabel(mappedGoal);

  inputs.push(...defaultInputsFor(`${taskType.category}.${taskType.subtype}`, text));
  formats.push(...defaultFormatsFor(`${taskType.category}.${taskType.subtype}`, `${outputGoal.category}.${outputGoal.subtype}`, text));
  // Configured aliases are still useful for narrow, explicit labels. Broad defaults come from task type.
  addMappedLabels(inputs, narrowInputAliases(aliases.input_dependencies), text);
  addMappedLabels(formats, narrowFormatAliases(aliases.output_formats), text);
  constraints.push(...defaultConstraintsFor(`${taskType.category}.${taskType.subtype}`, text));
  for (const [constraint, words] of Object.entries(narrowConstraintLexicon(constraintLexicon))) {
    if (includesAny(text, words)) constraints.push(constraint);
  }

  if (includesAny(text, ["markdown table", "markdown 表格"])) formats.push(l("markdown", "markdown_table"));
  if (includesAny(text, ["表格", "table"])) formats.push(l("markdown", "markdown_table"));
  if (includesAny(text, ["json"])) formats.push(l("structured_data", "json"));
  if (includesAny(text, ["yaml"])) formats.push(l("structured_data", "yaml"));
  if (includesAny(text, ["验证命令", "shell command"])) formats.push(l("code", "shell_command"));
  if (includesAny(text, ["sql"])) formats.push(l("code", "sql"));
  if (formats.length === 0 && outputGoal.category !== "unknown") formats.push(l("markdown", "markdown_sections"));

  if (includesAny(input.raw_tool_events || "", ["search_web"])) tools.push(l("search", "search_web"));
  if (includesAny(input.raw_tool_events || "", ["read_file"])) tools.push(l("read", "read_file"));
  if (includesAny(input.raw_tool_events || "", ["write_file", "edit_file"])) tools.push(l("write", "write_file"));
  if (includesAny(input.raw_tool_events || "", ["run_tests"])) tools.push(l("execute", "run_tests"));

  if (includesAny(text, ["mvp", "迭代"])) constraints.push("separate_mvp_iteration");
  if (includesAny(text, ["引用", "cite", "sources"])) constraints.push("cite_sources");
  if (includesAny(text, ["隐私", "privacy"])) constraints.push("preserve_privacy");

  if (includesAny(text, ["团队规范", "现有风格"])) fixed.push(l("team_context", "coding_standard"));
  if (includesAny(text, ["输出格式", "固定格式", "markdown", "json"])) fixed.push(l("output_constraint", "output_format_rule"));

  const labels: TaskLabels = {
    task_type: taskType,
    input_dependencies: dedupeLabels(inputs.length ? inputs : [l("unknown", "other")]),
    output_goal: outputGoal,
    output_formats: dedupeLabels(formats.length ? formats : [l("unknown", "other")]),
    tool_behaviors: dedupeLabels(tools),
    fixed_contexts: dedupeLabels(fixed)
  };

  const quality = qualityFromRaw(text);
  const taskLabel = `${taskType.category}.${taskType.subtype}`;
  const outputLabel = `${outputGoal.category}.${outputGoal.subtype}`;
  return {
    task_type: taskType,
    input_dependencies: labels.input_dependencies,
    output_goal: outputGoal,
    output_formats: labels.output_formats,
    constraints: dedupe(constraints.length ? constraints : ["unknown"]),
    tool_behaviors: labels.tool_behaviors,
    fixed_contexts: labels.fixed_contexts,
    task_summary: `${taskLabel} task producing ${outputLabel}.`,
    input_summary: `Uses ${labelsToStringSet(labels.input_dependencies).join(", ")} as input.`,
    output_summary: `Outputs ${outputLabel} as ${labelsToStringSet(labels.output_formats).join(", ")}.`,
    completion_confidence: quality.confidence,
    quality_score: quality.score,
    task_labels: labels
  };
}

function qualityFromRaw(text: string): { confidence: Confidence; score: number } {
  const retry = includesAny(text, ["不对", "重新", "错了", "再试一次", "try again", "regenerate"]);
  let score = 0.5;
  if (!retry) score += 0.2;
  if (includesAny(text, ["写入", "生成", "输出", "总结", "列出"])) score += 0.1;
  if (includesAny(text, ["命令", "搜索", "工具", "run", "search"])) score += 0.1;
  if (retry) score -= 0.3;
  const confidence: Confidence = retry ? "low" : "high";
  if (confidence === "low") score = Math.min(score, 0.5);
  return { confidence, score: Math.max(0, Math.min(1, Number(score.toFixed(2)))) };
}

function narrowInputAliases(map: Record<string, string[]>): Record<string, string[]> {
  const allow = new Set([
    "external_context.official_doc",
    "external_context.library_doc",
    "repo_context.package_manifest",
    "repo_context.docker_config",
    "repo_context.ci_config",
    "repo_context.test_config",
    "runtime_signal.build_output",
    "runtime_signal.test_failure_output",
    "runtime_signal.stack_trace",
    "runtime_signal.terminal_output",
    "database_context.schema",
    "data_context.metric_definition",
    "ui_context.accessibility_requirement",
    "git_context.commit_history",
    "git_context.changelog",
    "style_context.coding_standard"
  ]);
  return Object.fromEntries(Object.entries(map).filter(([label]) => allow.has(label)));
}

function narrowFormatAliases(map: Record<string, string[]>): Record<string, string[]> {
  const allow = new Set([
    "structured_data.json",
    "structured_data.yaml",
    "structured_data.csv",
    "code.shell_command",
    "code.sql",
    "code.config_snippet",
    "document_structure.skill_md_sections",
    "document_structure.test_case_template",
    "document_structure.release_note_sections",
    "document_structure.prd_sections"
  ]);
  return Object.fromEntries(Object.entries(map).filter(([label]) => allow.has(label)));
}

function narrowConstraintLexicon(map: Record<string, string[]>): Record<string, string[]> {
  const allow = new Set([
    "cite_sources",
    "preserve_privacy",
    "avoid_unconfirmed_claims",
    "backup_existing",
    "preserve_mapping",
    "verify_counts",
    "do_not_modify_config",
    "ask_before_system_writes",
    "adapt_reference_style",
    "create_script",
    "evaluate_tradeoff",
    "pm_resume_relevance",
    "include_tests",
    "group_by_type",
    "do_not_change_behavior",
    "do_not_change_public_api",
    "keep_backward_compatibility",
    "use_existing_style",
    "minimize_image",
    "rank_by_severity",
    "include_output_format",
    "preserve_existing_style",
    "avoid_overbroad_scope"
  ]);
  return Object.fromEntries(Object.entries(map).filter(([label]) => allow.has(label)));
}

function defaultInputsFor(task: string, text: string): TaxonomyLabel[] {
  const out: TaxonomyLabel[] = [];
  if (task === "product_pm.refine_requirement") out.push(l("product_context", "prd"), includesAny(text, ["前面", "讨论"]) ? l("documentation_context", "notes") : l("agent_context", "workflow_doc"));
  if (task === "product_pm.analyze_feedback") out.push(l("external_context", "web_article"), includesAny(text, ["skill"]) ? l("agent_context", "existing_skill") : l("product_context", "feature_request"));
  if (task === "product_pm.write_test_scenarios") out.push(l("product_context", "prd"), l("agent_context", "workflow_doc"));
  if (task === "product_pm.create_launch_plan") out.push(l("product_context", "design_spec"));
  if (task === "research.evaluate_tradeoff") out.push(includesAny(text, ["翻译", "36"]) ? l("external_context", "web_article") : l("unknown", "other"), includesAny(text, ["方向"]) ? l("product_context", "roadmap") : l("unknown", "other"));
  if (task === "agent_workflow.create_skill") out.push(l("external_context", "library_doc"), l("repo_context", "project_structure"));
  if (task === "agent_workflow.improve_skill") out.push(l("agent_context", "existing_skill"));
  if (task === "agent_workflow.debug_agent_behavior") out.push(l("agent_context", "tool_description"), l("runtime_signal", "terminal_output"));
  if (task.startsWith("dependency_management.")) out.push(l("runtime_signal", "terminal_output"), l("repo_context", "package_manifest"));
  if (task === "devops_ci.configure_env") out.push(includesAny(text, ["安装 homebrew", "codex cli"]) ? l("external_context", "official_doc") : l("product_context", "feature_request"), includesAny(text, ["安装"]) ? l("runtime_signal", "terminal_output") : l("unknown", "other"));
  if (task === "devops_ci.fix_dockerfile") out.push(l("repo_context", "docker_config"), l("runtime_signal", "build_output"));
  if (task === "debugging.investigate_build_failure") out.push(l("runtime_signal", "build_output"), l("repo_context", "ci_config"));
  if (task === "debugging.investigate_runtime_issue") out.push(l("runtime_signal", "stack_trace"), l("code", "stack_trace_related_code"));
  if (task === "debugging.fix_bug") out.push(l("code", "code_file"), l("runtime_signal", "test_failure_output"));
  if (task === "code_quality.code_review") out.push(includesAny(text, ["diff", "分支"]) ? l("git_context", "git_diff") : l("code", "code_file"));
  if (task === "code_quality.security_review") out.push(l("api_context", "auth_requirement"), l("code", "code_diff"));
  if (task === "code_quality.accessibility_review") out.push(l("code", "code_file"), l("ui_context", "accessibility_requirement"));
  if (task === "code_generation.write_unit_tests") out.push(l("code", "code_file"), l("repo_context", "test_config"), l("style_context", "testing_standard"));
  if (task === "code_generation.write_e2e_tests") out.push(l("code", "full_repository"), l("repo_context", "test_config"));
  if (task === "code_generation.write_feature") out.push(l("unknown", "other"));
  if (task === "git_workflow.write_pr_description") out.push(l("git_context", "git_diff"), l("documentation_context", "notes"));
  if (task === "git_workflow.write_release_summary") out.push(l("git_context", "commit_history"), l("git_context", "changelog"));
  if (task === "database.write_sql_query") out.push(l("database_context", "schema"), l("data_context", "metric_definition"));
  if (task === "performance.profile_performance") out.push(l("api_context", "endpoint_description"), l("database_context", "sql_query"));
  if (task === "code_migration.migrate_api_version") out.push(l("external_context", "official_doc"), l("style_context", "coding_standard"));
  if (task === "data_pipeline.debug_pipeline") out.push(l("data_context", "pipeline_config"), l("data_context", "dataset"));
  if (task === "frontend_ui.fix_responsive_design") out.push(l("code", "code_file"), l("ui_context", "css_file"));
  if (task === "frontend_ui.implement_ui") out.push(l("code", "code_file"));
  if (task === "prompt_engineering.improve_prompt") out.push(l("agent_context", "prompt_template"));
  if (task === "education.essay_scoring") out.push(l("education_context", "essay_text"), l("education_context", "scoring_rubric"), l("education_context", "exam_prompt"));
  return out.length ? out : [l("unknown", "other")];
}

function defaultFormatsFor(task: string, goal: string, text: string): TaxonomyLabel[] {
  if (task === "product_pm.refine_requirement") return goal === "product_artifact.prd" ? [l("markdown", "markdown_sections"), l("document_structure", "prd_sections")] : [l("markdown", "markdown_sections"), l("list", "issue_list")];
  if (task === "product_pm.analyze_feedback") return [l("markdown", "markdown_sections"), includesAny(text, ["方向", "简历"]) ? l("list", "priority_list") : l("list", "issue_list")];
  if (task === "product_pm.write_test_scenarios") return [l("markdown", "markdown_sections"), l("structured_data", "csv")];
  if (task === "agent_workflow.create_skill") return [l("document_structure", "skill_md_sections"), l("markdown", "markdown_table")];
  if (task === "agent_workflow.improve_skill") return [l("markdown", "markdown_sections")];
  if (task === "agent_workflow.debug_agent_behavior") return [l("markdown", "markdown_bullets")];
  if (task.startsWith("dependency_management.")) return [l("markdown", "markdown_sections"), l("code", "shell_command")];
  if (task === "devops_ci.configure_env") return [l("markdown", "markdown_sections")];
  if (task === "devops_ci.fix_dockerfile") return [l("markdown", "markdown_sections"), l("code", "config_snippet")];
  if (task.startsWith("debugging.")) return goal === "code_artifact.implementation_patch" ? [l("code", "patch_diff")] : [l("markdown", "markdown_sections"), l("list", "step_list")];
  if (task === "code_quality.code_review" || task === "code_quality.security_review") return [l("markdown", "markdown_bullets"), l("list", "severity_list")];
  if (task === "code_quality.accessibility_review") return [l("markdown", "markdown_bullets"), l("list", "issue_list")];
  if (task === "code_generation.write_unit_tests" || task === "code_generation.write_e2e_tests") return [l("code", "source_code"), l("document_structure", "test_case_template")];
  if (task === "code_generation.write_feature") return [l("prose", "concise_summary")];
  if (task === "git_workflow.write_pr_description") return [l("markdown", "markdown_sections"), l("markdown", "markdown_checklist")];
  if (task === "git_workflow.write_release_summary") return [l("markdown", "markdown_sections"), l("document_structure", "release_note_sections")];
  if (task === "database.write_sql_query") return [l("code", "sql"), l("markdown", "markdown_sections")];
  if (task === "performance.profile_performance") return [l("markdown", "markdown_sections"), l("list", "severity_list")];
  if (task === "code_migration.migrate_api_version") return [l("markdown", "markdown_sections"), l("code", "patch_diff")];
  if (task === "data_pipeline.debug_pipeline") return [l("markdown", "markdown_sections"), l("list", "checklist")];
  if (task === "frontend_ui.fix_responsive_design") return [l("markdown", "markdown_sections"), l("code", "patch_diff")];
  if (task === "frontend_ui.implement_ui") return [l("markdown", "markdown_bullets"), l("list", "issue_list")];
  if (task === "research.evaluate_tradeoff") return goal === "planning_artifact.task_plan" ? [l("markdown", "markdown_bullets")] : [l("markdown", "markdown_sections"), l("list", "priority_list")];
  if (task === "prompt_engineering.improve_prompt") return [l("markdown", "markdown_sections"), l("list", "checklist")];
  if (task === "education.essay_scoring") return [l("markdown", "markdown_sections"), l("education_structure", "criteria_score_list"), l("prose", "detailed_explanation")];
  return [l("markdown", "markdown_sections")];
}

function defaultConstraintsFor(task: string, text: string): string[] {
  const c: string[] = [];
  if (task === "product_pm.refine_requirement") c.push("clarify_assumptions", "include_actionable_questions");
  if (task === "product_pm.analyze_feedback") c.push("validate_demand");
  if (task === "product_pm.write_test_scenarios") c.push("preserve_privacy");
  if (task === "product_pm.create_launch_plan") c.push("create_script");
  if (task === "research.evaluate_tradeoff") c.push("evaluate_tradeoff");
  if (task === "agent_workflow.create_skill") c.push("backup_existing", "preserve_mapping", "verify_counts");
  if (task === "agent_workflow.improve_skill") c.push("include_trigger_words");
  if (task === "agent_workflow.debug_agent_behavior") c.push("report_capabilities", "do_not_modify_config");
  if (task === "dependency_management.upgrade_dependency" || task === "dependency_management.resolve_version_conflict") c.push("explain_failure");
  if (task === "devops_ci.configure_env") c.push(includesAny(text, ["优先级"]) ? "prioritize_install_order" : "ask_before_system_writes");
  if (task === "devops_ci.fix_dockerfile") c.push("minimize_image");
  if (task === "debugging.investigate_build_failure" || task === "debugging.investigate_runtime_issue") c.push("identify_root_cause", "include_verification_steps");
  if (task === "debugging.fix_bug") c.push("include_fix_plan");
  if (task === "code_quality.code_review") c.push("focus_on_correctness", "rank_by_severity", "include_fix_suggestions");
  if (task === "code_quality.security_review") c.push("focus_on_security", "rank_by_severity", "include_fix_suggestions");
  if (task === "code_quality.accessibility_review") c.push("focus_on_accessibility", "include_fix_suggestions");
  if (task === "code_generation.write_unit_tests") c.push("follow_existing_style", "include_edge_cases");
  if (task === "code_generation.write_e2e_tests") c.push("use_existing_style");
  if (task === "code_generation.write_feature" || task === "research.evaluate_tradeoff" && includesAny(text, ["哪里都可以", "越快越好"])) c.push("unknown");
  if (task === "git_workflow.write_pr_description") c.push("include_tests", "include_risks");
  if (task === "git_workflow.write_release_summary") c.push("include_risks", "group_by_type");
  if (task === "database.write_sql_query") c.push("return_sql", "explain_metric");
  if (task === "performance.profile_performance") c.push("rank_by_severity");
  if (task === "code_migration.migrate_api_version") c.push("keep_backward_compatibility", "include_risks");
  if (task === "data_pipeline.debug_pipeline") c.push("validate_data_quality", "include_verification_steps");
  if (task === "frontend_ui.fix_responsive_design") c.push("verify_mobile", "preserve_existing_style");
  if (task === "frontend_ui.implement_ui") c.push("focus_on_ui", "preserve_existing_style");
  if (task === "prompt_engineering.improve_prompt") c.push("include_output_format");
  if (task === "education.essay_scoring") c.push("score_by_rubric", "evaluate_content_grammar_coherence", "use_five_band_scale", "preserve_exam_standard");
  return c;
}
