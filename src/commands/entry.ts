import { entrySkillMarkdown } from "../core/entry-skill";
import { companionCommand } from "../core/companion-command";
import { entrySkillStatus } from "../core/entry-status";
import { hasFlag, printResult } from "../core/output";

export function runEntry(args: string[]): void {
  const json = hasFlag(args, "--json");
  const print = hasFlag(args, "--print");
  const codex = entrySkillStatus("codex");
  const claude = entrySkillStatus("claude");
  const result = {
    codex,
    claude,
    next_steps: [
      `运行 ${companionCommand("init")} 安装或更新 Agent Entry Skill。`,
      "重启 Codex / Claude Code，让 agent 重新加载 skill。",
      "在 agent 中输入 $skillsense 验证入口。"
    ],
    ...(print ? { markdown: entrySkillMarkdown() } : {})
  };
  printResult(result, json);
}
