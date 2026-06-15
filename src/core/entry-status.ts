import fs from "node:fs";
import path from "node:path";
import { agentSkillRoot } from "./paths";

export const requiredEntrySnippets = [
  "---\nname: skillsense",
  "description:",
  "inbox --include-observing --json",
  "observe-current --json",
  "observing_workflows",
  "workflow_stage",
  "build-skill --recommendation"
];

export interface EntrySkillStatus {
  path: string;
  exists: boolean;
  current: boolean;
}

export function entrySkillPath(agent: "codex" | "claude"): string {
  return path.join(agentSkillRoot(agent), "skillsense", "SKILL.md");
}

export function entrySkillCurrent(file: string): boolean {
  if (!fs.existsSync(file)) return false;
  const markdown = fs.readFileSync(file, "utf8");
  return requiredEntrySnippets.every((snippet) => markdown.includes(snippet));
}

export function entrySkillStatus(agent: "codex" | "claude"): EntrySkillStatus {
  const file = entrySkillPath(agent);
  const exists = fs.existsSync(file);
  return {
    path: file,
    exists,
    current: exists && entrySkillCurrent(file)
  };
}
