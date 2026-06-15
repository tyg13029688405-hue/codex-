import { hasFlag, printResult } from "../core/output";

export function runCaptureLast(args: string[]): void {
  const json = hasFlag(args, "--json");
  printResult({
    status: "deprecated",
    message: "capture-last 已被 build-skill --last 替代。请使用 build-skill --last --json，或 build-skill --last --topic \"<topic>\" --json。"
  }, json);
}
