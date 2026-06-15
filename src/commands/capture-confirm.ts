import { hasFlag, printResult } from "../core/output";

export function runCaptureConfirm(args: string[]): void {
  const json = hasFlag(args, "--json");
  const id = args.find((arg) => !arg.startsWith("--"));
  if (!id) {
    printResult({ status: "missing_id", message: "请提供 capture_id。capture-confirm 已被 build-skill-confirm 替代。" }, json);
    return;
  }
  printResult({
    status: "deprecated",
    message: "capture-confirm 已被 build-skill-confirm 替代。请使用 build-skill --last --json 生成模板，再使用 build-skill-confirm <builder_id> --json。"
  }, json);
}
