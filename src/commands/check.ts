import path from "node:path";
import { db } from "../core/db";
import { sqlQuote } from "../core/db";
import { checkDraftPath } from "../core/quality-checker";
import { hasFlag, printResult } from "../core/output";

export function runCheck(args: string[]): void {
  const id = args.find((arg) => !arg.startsWith("--"));
  const json = hasFlag(args, "--json");
  if (!id) {
    printResult({ message: "请提供 draft_id。" }, json);
    return;
  }
  const database = db();
  database.init();
  const draft = database.get<{ path: string }>(`SELECT path FROM drafts WHERE id = ${sqlQuote(id)} LIMIT 1`);
  const draftPath = draft?.path ?? id;
  const result = checkDraftPath(path.resolve(draftPath));
  if (draft) {
    const status = result.passed ? "ready" : "needs_review";
    const now = new Date().toISOString();
    database.exec(`
      UPDATE drafts
      SET status = ${sqlQuote(status)},
          quality_check_json = ${sqlQuote(JSON.stringify(result))},
          updated_at = ${sqlQuote(now)}
      WHERE id = ${sqlQuote(id)};
    `);
    printResult({
      ...result,
      status,
      message: result.passed ? "检查通过，草稿已标记为 ready，可以安装。" : "检查未通过，草稿仍需修改。"
    }, json);
    return;
  }
  printResult(result, json);
}
