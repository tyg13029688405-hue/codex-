import { db } from "../core/db";
import { clearAll, clearDrafts, clearOld } from "../core/clear";
import { hasFlag, printResult } from "../core/output";

export function runClear(args: string[]): void {
  const json = hasFlag(args, "--json");
  const database = db();
  database.init();
  if (hasFlag(args, "--all")) {
    printResult(clearAll(database), json);
    return;
  }
  if (hasFlag(args, "--drafts")) {
    printResult(clearDrafts(database), json);
    return;
  }
  printResult(clearOld(database), json);
}
