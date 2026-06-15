import fs from "node:fs";
import path from "node:path";
import { db } from "../core/db";
import { ensureConfig } from "../core/config";
import { ensureDir } from "../core/fs";
import { paths } from "../core/paths";
import { entrySkillMarkdown } from "../core/entry-skill";
import { companionCommand } from "../core/companion-command";
import { runDoctor } from "./doctor";
import { ensureUserTaxonomy } from "../core/taxonomy";
import { ensureExtractorConfigs } from "../core/extractor-config";

function installEntrySkill(root: string): string {
  const dir = path.join(root, "skillsense");
  ensureDir(dir);
  const file = path.join(dir, "SKILL.md");
  fs.writeFileSync(file, entrySkillMarkdown(), "utf8");
  return file;
}

export function runInit(json = false): void {
  const created: string[] = [];
  for (const dir of [paths.root, paths.drafts, paths.export, paths.logs]) {
    ensureDir(dir);
    created.push(dir);
  }
  ensureConfig();
  ensureUserTaxonomy();
  ensureExtractorConfigs();
  db().init();

  const installed: string[] = [];
  const warnings: string[] = [];
  try {
    installed.push(installEntrySkill(paths.codexSkillRoot));
  } catch (error) {
    warnings.push(`Codex Agent Entry Skill 写入失败: ${(error as Error).message}`);
  }
  try {
    installed.push(installEntrySkill(paths.claudeSkillRoot));
  } catch (error) {
    warnings.push(`Claude Agent Entry Skill 写入失败: ${(error as Error).message}`);
  }

  const doctor = runDoctor(true);
  const result = {
    message: "SkillSense 初始化完成。",
    created,
    installed,
    warnings,
    doctor
  };

  if (json) {
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    return;
  }

  process.stdout.write("SkillSense 初始化完成。\n\n");
  process.stdout.write("已创建：\n");
  for (const item of created) process.stdout.write(`- ${item}\n`);
  process.stdout.write("\n已安装：\n");
  for (const item of installed) process.stdout.write(`- ${item}\n`);
  if (warnings.length > 0) {
    process.stdout.write("\n警告：\n");
    for (const item of warnings) process.stdout.write(`- ${item}\n`);
  }
  process.stdout.write(`\n下一步：\n1. 运行 ${companionCommand("scan --mock")}\n2. 运行 ${companionCommand("inbox")}\n3. 重启 Codex / Claude Code 后，在 agent 中输入 $skillsense\n`);
}
