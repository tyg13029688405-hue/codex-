import fs from "node:fs";
import path from "node:path";
import { Database, sqlQuote } from "./db";
import { agentSkillRoot } from "./paths";
import { ensureDir } from "./fs";
import { checkDraftPath } from "./quality-checker";
import { slugify } from "./naming";

type AgentTarget = "codex" | "claude" | "all";

interface DraftRow {
  id: string;
  recommendation_id: string;
  path: string;
  status: string;
}

function titleFromSkill(markdown: string): string {
  return markdown.match(/^#\s+(.+)$/m)?.[1]?.trim() ?? "skillsense-draft";
}

export function installDraft(database: Database, draftId: string, target: AgentTarget): { installed: string[]; blocked: string[]; message: string } {
  const draft = database.get<DraftRow>(`SELECT * FROM drafts WHERE id = ${sqlQuote(draftId)} LIMIT 1`);
  if (!draft) return { installed: [], blocked: [], message: `未找到 draft: ${draftId}` };
  if (draft.status !== "ready") {
    return { installed: [], blocked: ["draft_not_ready"], message: `草稿尚未标记为 ready。请修正需要核对的内容后运行：skillsense check ${draftId}` };
  }

  const check = checkDraftPath(draft.path);
  if (!check.passed) {
    const issues = check.required.filter((item) => !item.passed).map((item) => item.message);
    return { installed: [], blocked: ["quality_check", ...issues], message: `草稿必须项检查未通过。请修正后运行：skillsense check ${draftId}` };
  }

  const skillPath = path.join(draft.path, "SKILL.md");
  const markdown = fs.readFileSync(skillPath, "utf8");
  const slug = slugify(titleFromSkill(markdown));
  const agents = target === "all" ? ["codex", "claude"] as const : [target];
  const installed: string[] = [];
  const blocked: string[] = [];

  for (const agent of agents) {
    const destDir = path.join(agentSkillRoot(agent), slug);
    const destFile = path.join(destDir, "SKILL.md");
    if (fs.existsSync(destFile)) {
      blocked.push(`${agent}: 同名 skill 已存在: ${destFile}`);
      continue;
    }
    ensureDir(destDir);
    fs.copyFileSync(skillPath, destFile);
    installed.push(destFile);
  }

  if (installed.length > 0) {
    const now = new Date().toISOString();
    database.exec(`
      UPDATE drafts SET status = 'installed', updated_at = ${sqlQuote(now)} WHERE id = ${sqlQuote(draftId)};
      UPDATE recommendations SET status = 'installed', updated_at = ${sqlQuote(now)} WHERE id = ${sqlQuote(draft.recommendation_id)};
    `);
  }

  return {
    installed,
    blocked,
    message: installed.length > 0 ? "安装完成。" : "没有安装任何 skill。"
  };
}
