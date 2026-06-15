import { execFileSync } from "node:child_process";
import { ensureConfig, loadConfig } from "../core/config";
import { companionCommand, resolveCompanionCommand } from "../core/companion-command";
import { db } from "../core/db";
import { entrySkillStatus } from "../core/entry-status";
import { hasFlag, printResult } from "../core/output";
import { probeCodexSessions } from "../adapters/codex";

function inboxExecutable(): boolean {
  try {
    execFileSync("sh", ["-lc", companionCommand("inbox --json")], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

function shortError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  const runtime = message.match(/Runtime error[^\n]+/);
  return runtime?.[0] ?? message.split("\n")[0] ?? message;
}

export function runCodexReady(args: string[]): void {
  const json = hasFlag(args, "--json");
  const warnings: string[] = [];
  try {
    ensureConfig();
  } catch (error) {
    warnings.push(`配置初始化失败：${shortError(error)}`);
  }
  let databaseWritable = true;
  try {
    db().init();
  } catch (error) {
    databaseWritable = false;
    warnings.push(`本地状态数据库不可写：${shortError(error)}`);
  }

  const config = loadConfig();
  const entry = entrySkillStatus("codex");
  const cli = {
    command: resolveCompanionCommand(),
    inbox_json_ok: inboxExecutable()
  };
  const sessions = probeCodexSessions(config.agents.codex.session_paths);
  const ready = entry.current && cli.inbox_json_ok && databaseWritable;
  const nextSteps: string[] = [];

  if (!entry.exists) {
    nextSteps.push(`运行 ${companionCommand("init")} 安装 Codex 入口。`);
  } else if (!entry.current) {
    nextSteps.push(`运行 ${companionCommand("init")} 更新 Codex 入口。`);
  }
  if (!cli.inbox_json_ok) {
    nextSteps.push("先修复 Companion CLI，使推荐队列可以正常读取。");
  }
  if (!databaseWritable) {
    nextSteps.push("请在普通终端中运行此命令，或修复 ~/.skillsense/skillsense.sqlite 的写入权限。");
  }
  if (entry.current) {
    nextSteps.push("重启 Codex，让它重新加载 SkillSense。");
    nextSteps.push("在 Codex 中输入 $skillsense 验证入口。");
  }
  if (sessions.rollout_files_found === 0) {
    nextSteps.push("如果要扫描真实对话，请确认 config.json 中的 Codex session 路径。");
  } else {
    nextSteps.push(`可运行 ${companionCommand("scan --since-last")} 扫描真实 Codex 会话。`);
  }

  const result = {
    ready,
    companion_cli: cli,
    codex_entry_skill: entry,
    codex_sessions: {
      configured_paths: sessions.configured_paths,
      rollout_files_found: sessions.rollout_files_found,
      parseable_files: sessions.parseable_files,
      task_samples_found: sessions.task_samples_found,
      workflow_anchors_found: sessions.workflow_anchors_found,
      anchor_followups_found: sessions.anchor_followups_found,
      warnings: [...warnings, ...sessions.warnings]
    },
    next_steps: nextSteps
  };

  if (json) {
    printResult(result, true);
    return;
  }

  process.stdout.write(`SkillSense Codex 接入${ready ? "已就绪" : "还需要处理"}。\n\n`);
  process.stdout.write(`入口文件：${entry.path}\n`);
  process.stdout.write(`入口状态：${entry.current ? "已是最新版" : entry.exists ? "需要更新" : "未安装"}\n`);
  process.stdout.write(`CLI 状态：${cli.inbox_json_ok ? "可读取推荐队列" : "推荐队列读取失败"}\n`);
  process.stdout.write(`真实会话：找到 ${sessions.rollout_files_found} 个文件，可解析 ${sessions.parseable_files} 个，识别 ${sessions.task_samples_found} 个任务样本。\n`);
  const allWarnings = [...warnings, ...sessions.warnings];
  if (allWarnings.length > 0) {
    process.stdout.write("\n提示：\n");
    for (const warning of allWarnings) process.stdout.write(`- ${warning}\n`);
  }
  process.stdout.write("\n下一步：\n");
  for (const [index, step] of nextSteps.entries()) process.stdout.write(`${index + 1}. ${step}\n`);
}
