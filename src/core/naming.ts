export function titleForTaskType(taskType: string): string {
  const titles: Record<string, string> = {
    code_review: "代码审查工作流",
    "code_quality.code_review": "代码审查工作流",
    "code_quality.security_review": "安全审查工作流",
    "code_quality.performance_review": "性能审查工作流",
    "code_quality.accessibility_review": "可访问性审查工作流",
    test_generation: "测试生成工作流",
    "code_generation.write_unit_tests": "单元测试生成工作流",
    "code_generation.write_integration_tests": "集成测试生成工作流",
    "code_generation.write_e2e_tests": "端到端测试生成工作流",
    "code_generation.write_feature": "功能开发工作流",
    "code_generation.write_component": "组件开发工作流",
    "code_generation.write_script": "脚本编写工作流",
    docs_generation: "文档生成工作流",
    "documentation.write_usage_guide": "使用文档生成工作流",
    "documentation.write_readme": "README 编写工作流",
    "documentation.write_api_doc": "接口文档编写工作流",
    "documentation.summarize_prd": "PRD 总结工作流",
    refactor: "重构工作流",
    "refactoring.refactor_module": "模块重构工作流",
    "refactoring.simplify_code": "代码简化工作流",
    "refactoring.improve_types": "类型优化工作流",
    debug: "调试分析工作流",
    "debugging.diagnose_error": "错误诊断工作流",
    "debugging.fix_bug": "Bug 修复工作流",
    "debugging.investigate_test_failure": "测试失败排查工作流",
    "debugging.investigate_build_failure": "构建失败排查工作流",
    "product_pm.write_prd": "PRD 编写工作流",
    "product_pm.refine_requirement": "需求优化工作流",
    "product_pm.create_launch_plan": "发布计划制定工作流",
    "product_pm.analyze_feedback": "用户反馈分析工作流",
    "product_pm.write_test_scenarios": "测试场景设计工作流",
    "research.compare_tools": "工具对比研究工作流",
    "research.evaluate_tradeoff": "方案权衡分析工作流",
    "research.summarize_docs": "资料总结工作流",
    "research.investigate_library": "库调研工作流",
    "agent_workflow.create_skill": "Skill 草稿创建工作流",
    "agent_workflow.improve_skill": "Skill 优化工作流",
    "agent_workflow.design_tool_usage": "Agent 工具使用设计工作流",
    "agent_workflow.debug_agent_behavior": "Agent 行为排查工作流",
    "database.write_sql_query": "SQL 查询生成工作流",
    "database.optimize_query": "SQL 查询优化工作流",
    "git_workflow.write_pr_description": "PR 描述编写工作流",
    "git_workflow.write_release_summary": "发布总结编写工作流",
    "dependency_management.upgrade_dependency": "依赖升级工作流",
    "dependency_management.resolve_version_conflict": "依赖冲突处理工作流",
    "frontend_ui.fix_responsive_design": "响应式界面修复工作流",
    "frontend_ui.implement_ui": "界面实现工作流",
    "devops_ci.configure_env": "环境配置工作流",
    "performance.profile_performance": "性能分析工作流",
    "education.essay_scoring": "考研英语作文评分工作流",
    "education.writing_assessment": "英语写作评估工作流",
    "education.exam_rubric_review": "考试评分标准审查工作流",
    "education.essay_revision": "英语作文修改建议工作流"
  };
  if (titles[taskType]) return titles[taskType];
  const [category, subtype] = taskType.split(".");
  const categoryNames: Record<string, string> = {
    code_quality: "代码质量",
    code_generation: "代码生成",
    debugging: "调试",
    refactoring: "重构",
    documentation: "文档",
    architecture: "架构设计",
    frontend_ui: "前端界面",
    backend_api: "后端接口",
    database: "数据库",
    devops_ci: "工程配置",
    git_workflow: "Git 协作",
    dependency_management: "依赖管理",
    performance: "性能",
    data_analysis: "数据分析",
    product_pm: "产品规划",
    research: "调研分析",
    prompt_engineering: "提示词优化",
    agent_workflow: "Agent 工作流",
    education: "教育评估"
  };
  if (categoryNames[category]) return `${categoryNames[category]}工作流`;
  if (subtype) return "重复任务工作流";
  return "重复任务工作流";
}

export function slugify(input: string): string {
  return input
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60) || "skillsense-draft";
}
