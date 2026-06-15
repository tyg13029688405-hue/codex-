import os from "node:os";
import fs from "node:fs";
import path from "node:path";

export function homePath(...parts: string[]): string {
  return path.join(os.homedir(), ...parts);
}

function canWriteDir(dir: string): boolean {
  try {
    fs.mkdirSync(dir, { recursive: true });
    const probe = path.join(dir, `.skillsense-write-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`);
    fs.writeFileSync(probe, "ok", "utf8");
    fs.unlinkSync(probe);
    return true;
  } catch {
    return false;
  }
}

function resolveStateRoot(): string {
  const candidates = [
    process.env.SKILLSENSE_HOME,
    homePath(".skillsense"),
    path.join(os.tmpdir(), "skillsense", os.userInfo().username || "user")
  ].filter((value): value is string => Boolean(value));
  for (const candidate of candidates) {
    if (canWriteDir(candidate)) return candidate;
  }
  const fallback = path.join(os.tmpdir(), "skillsense-fallback");
  fs.mkdirSync(fallback, { recursive: true });
  return fallback;
}

const stateRoot = resolveStateRoot();

export const paths = {
  root: stateRoot,
  config: path.join(stateRoot, "config.json"),
  db: path.join(stateRoot, "skillsense.sqlite"),
  drafts: path.join(stateRoot, "drafts"),
  export: path.join(stateRoot, "export"),
  logs: path.join(stateRoot, "logs"),
  taxonomy: path.join(stateRoot, "taxonomy.json"),
  aliases: path.join(stateRoot, "aliases.json"),
  outputGoalMap: path.join(stateRoot, "output-goal-map.json"),
  constraintLexicon: path.join(stateRoot, "constraint-lexicon.json"),
  codexSkillRoot: process.env.SKILLSENSE_CODEX_SKILL_ROOT || homePath(".codex", "skills"),
  claudeSkillRoot: process.env.SKILLSENSE_CLAUDE_SKILL_ROOT || homePath(".claude", "skills")
};

export function agentSkillRoot(agent: "codex" | "claude"): string {
  if (agent === "codex") return process.env.SKILLSENSE_CODEX_SKILL_ROOT || paths.codexSkillRoot;
  return process.env.SKILLSENSE_CLAUDE_SKILL_ROOT || paths.claudeSkillRoot;
}
