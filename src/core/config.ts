import fs from "node:fs";
import { paths } from "./paths";
import { readJson, writeJson } from "./fs";

export interface SkillSenseConfig {
  version: number;
  agents: {
    codex: { enabled: boolean; session_paths: string[] };
    claude: { enabled: boolean; transcript_paths: string[] };
  };
  model: {
    provider: "none" | "openai" | "claude" | "local";
    api_key_env?: string;
  };
}

export const defaultConfig: SkillSenseConfig = {
  version: 1,
  agents: {
    codex: {
      enabled: true,
      session_paths: [
        "~/.codex/sessions",
        "~/.codex/archived_sessions"
      ]
    },
    claude: {
      enabled: true,
      transcript_paths: [
        "~/.claude/projects"
      ]
    }
  },
  model: {
    provider: "none",
    api_key_env: "SKILLSENSE_API_KEY"
  }
};

export function loadConfig(): SkillSenseConfig {
  return readJson(paths.config, defaultConfig);
}

export function ensureConfig(): SkillSenseConfig {
  if (!fs.existsSync(paths.config)) {
    writeJson(paths.config, defaultConfig);
  }
  return loadConfig();
}

export function expandHome(input: string): string {
  if (input === "~") return process.env.HOME || input;
  if (input.startsWith("~/")) return `${process.env.HOME || ""}${input.slice(1)}`;
  return input;
}
