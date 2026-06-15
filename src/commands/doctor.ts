import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { db } from "../core/db";
import { ensureConfig, expandHome, loadConfig } from "../core/config";
import { paths } from "../core/paths";
import { ensureUserTaxonomy } from "../core/taxonomy";
import { ensureExtractorConfigs } from "../core/extractor-config";
import { companionCommand } from "../core/companion-command";
import { entrySkillCurrent, entrySkillPath } from "../core/entry-status";
import { probeCodexSessions, CodexProbeReport } from "../adapters/codex";

export interface DoctorResult {
  ok: boolean;
  checks: Array<{ name: string; ok: boolean; message: string }>;
  warnings: string[];
  codex_report?: CodexProbeReport;
}

export function runDoctor(options: boolean | { returnOnly?: boolean; codexReport?: boolean; json?: boolean } = false): DoctorResult {
  const normalizedOptions = typeof options === "boolean" ? { returnOnly: options, codexReport: false, json: true } : options;
  const checks: DoctorResult["checks"] = [];
  const warnings: string[] = [];

  function check(name: string, ok: boolean, message: string): void {
    checks.push({ name, ok, message });
    if (!ok) warnings.push(message);
  }

  ensureConfig();
  ensureUserTaxonomy();
  ensureExtractorConfigs();
  db().init();
  const config = loadConfig();

  check("root_dir", fs.existsSync(paths.root), `${paths.root} 存在`);
  check("config", fs.existsSync(paths.config), `${paths.config} 存在`);
  check("task_rules", fs.existsSync(paths.taxonomy), "任务识别规则已就绪");
  check("phrase_rules", fs.existsSync(paths.aliases), "常用表达规则已就绪");
  check("output_rules", fs.existsSync(paths.outputGoalMap), "输出形式规则已就绪");
  check("constraint_rules", fs.existsSync(paths.constraintLexicon), "约束识别规则已就绪");
  check("sqlite", fs.existsSync(paths.db), `${paths.db} 存在`);

  try {
    db().exec("CREATE TABLE IF NOT EXISTS doctor_probe (id TEXT); DROP TABLE doctor_probe;");
    check("sqlite_write", true, "SQLite 可写");
  } catch (error) {
    check("sqlite_write", false, `SQLite 写入失败: ${(error as Error).message}`);
  }

  const codexEntry = entrySkillPath("codex");
  const claudeEntry = entrySkillPath("claude");
  const codexEntryExists = fs.existsSync(codexEntry);
  const claudeEntryExists = fs.existsSync(claudeEntry);
  const codexEntryFresh = entrySkillCurrent(codexEntry);
  const claudeEntryFresh = entrySkillCurrent(claudeEntry);
  checks.push({
    name: "codex_entry_skill",
    ok: codexEntryExists,
    message: codexEntryExists ? `Codex Agent Entry Skill 已安装: ${codexEntry}` : `Codex Agent Entry Skill 未安装: ${codexEntry}`
  });
  if (!codexEntryExists) warnings.push(`Codex Agent Entry Skill 未安装: ${codexEntry}`);
  checks.push({
    name: "codex_entry_skill_current",
    ok: codexEntryFresh,
    message: codexEntryFresh ? "Codex Agent Entry Skill 已是最新入口。" : `Codex Agent Entry Skill 内容过旧，请重新运行 ${companionCommand("init")}: ${codexEntry}`
  });
  if (codexEntryExists && !codexEntryFresh) warnings.push(`Codex Agent Entry Skill 内容过旧，请重新运行 ${companionCommand("init")}: ${codexEntry}`);
  checks.push({
    name: "claude_entry_skill",
    ok: claudeEntryExists,
    message: claudeEntryExists ? `Claude Agent Entry Skill 已安装: ${claudeEntry}` : `Claude Agent Entry Skill 未安装: ${claudeEntry}`
  });
  if (!claudeEntryExists) warnings.push(`Claude Agent Entry Skill 未安装: ${claudeEntry}`);
  checks.push({
    name: "claude_entry_skill_current",
    ok: !claudeEntryExists || claudeEntryFresh,
    message: !claudeEntryExists ? "Claude Agent Entry Skill 未安装，跳过版本检查。" : claudeEntryFresh ? "Claude Agent Entry Skill 已是最新入口。" : `Claude Agent Entry Skill 内容过旧，请重新运行 ${companionCommand("init")}: ${claudeEntry}`
  });
  if (claudeEntryExists && !claudeEntryFresh) warnings.push(`Claude Agent Entry Skill 内容过旧，请重新运行 ${companionCommand("init")}: ${claudeEntry}`);

  for (const configuredPath of config.agents.codex.session_paths) {
    const expanded = expandHome(configuredPath);
    const exists = fs.existsSync(expanded);
    checks.push({
      name: `codex_path:${configuredPath}`,
      ok: exists,
      message: exists ? `Codex 路径存在: ${expanded}` : `Codex 路径不存在或不可访问: ${expanded}`
    });
    if (!exists) warnings.push(`Codex 路径不存在或不可访问: ${expanded}`);
  }
  for (const configuredPath of config.agents.claude.transcript_paths) {
    const expanded = expandHome(configuredPath);
    const exists = fs.existsSync(expanded);
    checks.push({
      name: `claude_path:${configuredPath}`,
      ok: exists,
      message: exists ? `Claude 路径存在: ${expanded}` : `Claude 路径不存在或不可访问: ${expanded}`
    });
    if (!exists) warnings.push(`Claude 路径不存在或不可访问: ${expanded}`);
  }

  try {
    execFileSync("sh", ["-lc", companionCommand("inbox --json")], { encoding: "utf8" });
    check("inbox_json", true, `${companionCommand("inbox --json")} 可执行`);
  } catch (error) {
    check("inbox_json", false, `${companionCommand("inbox --json")} 执行失败: ${(error as Error).message}`);
  }

  const codexReport = normalizedOptions.codexReport ? probeCodexSessions(config.agents.codex.session_paths) : undefined;
  if (codexReport) warnings.push(...codexReport.warnings);

  const result = {
    ok: checks
      .filter((item) => !item.name.includes("_path:"))
      .filter((item) => !item.name.endsWith("_entry_skill"))
      .every((item) => item.ok),
    checks,
    warnings,
    ...(codexReport ? { codex_report: codexReport } : {})
  };

  if (!normalizedOptions.returnOnly) {
    if (normalizedOptions.json) {
      process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    } else {
      process.stdout.write(`SkillSense doctor ${result.ok ? "通过" : "发现需要处理的问题"}。\n`);
      if (codexReport) {
        process.stdout.write("\nCodex 会话探测：\n");
        process.stdout.write(`- 找到 session 文件：${codexReport.rollout_files_found}\n`);
        process.stdout.write(`- 可解析文件：${codexReport.parseable_files}\n`);
        process.stdout.write(`- 识别任务样本：${codexReport.task_samples_found}\n`);
        process.stdout.write(`- 长提示工作流：${codexReport.workflow_anchors_found}\n`);
        process.stdout.write(`- 继承式继续任务：${codexReport.anchor_followups_found}\n`);
        process.stdout.write(`- 使用工具的任务：${codexReport.used_tool_samples}\n`);
      }
      if (warnings.length > 0) {
        process.stdout.write("\n提示：\n");
        for (const warning of warnings) process.stdout.write(`- ${warning}\n`);
      }
    }
  }
  return result;
}
