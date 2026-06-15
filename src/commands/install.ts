import { db } from "../core/db";
import { installDraft } from "../core/installer";
import { hasFlag, optionValue, printResult } from "../core/output";

export function runInstall(args: string[]): void {
  const id = args.find((arg) => !arg.startsWith("--") && arg !== "codex" && arg !== "claude" && arg !== "all");
  const json = hasFlag(args, "--json");
  const agent = (optionValue(args, "--agent") ?? "all") as "codex" | "claude" | "all";
  if (!id) {
    printResult({ message: "请提供 draft_id。" }, json);
    return;
  }
  const database = db();
  database.init();
  try {
    const result = installDraft(database, id, agent);
    printResult(result, json);
  } catch (error) {
    printResult({
      installed: [],
      blocked: ["install_error"],
      message: error instanceof Error ? error.message : String(error)
    }, json);
  }
}
