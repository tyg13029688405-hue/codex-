import fs from "node:fs";
import { Database, sqlQuote } from "./db";
import { paths } from "./paths";
import { removeDirContents } from "./fs";

export function clearOld(database: Database): { message: string } {
  const cutoff = new Date(Date.now() - 30 * 864e5).toISOString();
  database.exec(`DELETE FROM task_samples WHERE occurred_at < ${sqlQuote(cutoff)};`);
  return { message: "已清理 30 天前的历史记录。" };
}

export function clearDrafts(database: Database): { message: string } {
  removeDirContents(paths.drafts);
  database.exec("DELETE FROM drafts;");
  return { message: "已清空草稿。" };
}

export function clearAll(database: Database): { message: string } {
  database.exec(`
    DELETE FROM task_samples;
    DELETE FROM task_clusters;
    DELETE FROM workflow_anchors;
    DELETE FROM recommendations;
    DELETE FROM workflow_confirmation_queue;
    DELETE FROM drafts;
    DELETE FROM feedback_events;
    DELETE FROM scan_cursors;
  `);
  removeDirContents(paths.drafts);
  removeDirContents(paths.export);
  if (!fs.existsSync(paths.logs)) fs.mkdirSync(paths.logs, { recursive: true });
  return { message: "已清空 SkillSense 数据，保留 config.json 和 logs/。" };
}
