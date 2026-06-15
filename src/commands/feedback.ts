import { db } from "../core/db";
import { dismissRecommendation, ignoreRecommendation } from "../core/feedback";
import { hasFlag, printResult } from "../core/output";

export function runDismiss(args: string[]): void {
  const id = args.find((arg) => !arg.startsWith("--"));
  const json = hasFlag(args, "--json");
  if (!id) {
    printResult({ message: "请提供 recommendation_id。" }, json);
    return;
  }
  printResult(dismissRecommendation(db(), id), json);
}

export function runIgnore(args: string[]): void {
  const id = args.find((arg) => !arg.startsWith("--"));
  const json = hasFlag(args, "--json");
  if (!id) {
    printResult({ message: "请提供 recommendation_id。" }, json);
    return;
  }
  printResult(ignoreRecommendation(db(), id), json);
}
