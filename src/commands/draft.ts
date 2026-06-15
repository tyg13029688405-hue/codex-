import { db } from "../core/db";
import { createDraft } from "../core/draft-generator";
import { hasFlag, printResult } from "../core/output";

export function runDraft(args: string[]): void {
  const id = args.find((arg) => !arg.startsWith("--"));
  const json = hasFlag(args, "--json");
  const enhance = hasFlag(args, "--enhance");
  if (!id) {
    printResult({ message: "请提供 recommendation_id。" }, json);
    return;
  }
  const database = db();
  database.init();
  const result = createDraft(database, id, enhance);
  printResult(result, json);
}
