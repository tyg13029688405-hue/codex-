import { db } from "../core/db";
import { sendTestNotification } from "../core/notifier";
import { hasFlag, printResult } from "../core/output";

export function runNotify(args: string[]): void {
  const database = db();
  database.init();
  const json = hasFlag(args, "--json");
  const test = hasFlag(args, "--test");

  if (!test) {
    printResult({ message: "请使用 skillsense notify --test 测试系统通知。" }, json);
    return;
  }

  const result = sendTestNotification(database);
  if (json) {
    printResult(result, true);
    return;
  }
  if (result.sent > 0) {
    process.stdout.write(`测试通知已发送。\n通知方式：${result.backend ?? "unknown"}\n`);
    if (result.backend !== "terminal-notifier") {
      process.stdout.write("提示：当前未使用 terminal-notifier，macOS 可能只记录通知而不显示右上角横幅。\n");
    }
    return;
  }
  process.stdout.write(`测试通知未发送：${result.warnings.join("; ")}\n`);
}
