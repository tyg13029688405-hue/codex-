import { hasFlag, printResult } from "../core/output";

export function runConfirmWorkflow(args: string[]): void {
  const id = args.find((arg) => !arg.startsWith("--"));
  const json = hasFlag(args, "--json");
  if (!id) {
    printResult({
      status: "deprecated",
      message: "confirm-workflow 已被 build-skill --recommendation 替代。请先运行 inbox --include-observing --json，再使用 build-skill --recommendation <id> --json。"
    }, json);
    return;
  }
  printResult({
    status: "deprecated",
    id,
    message: "confirm-workflow 已停止生成旧格式草稿。请使用 build-skill --recommendation <id> --json 查看六段模板，再用 build-skill-confirm <builder_id> --json 生成草稿。"
  }, json);
}
