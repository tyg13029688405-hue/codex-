import { db } from "../core/db";
import { scanMock, scanReal } from "../core/scanner";
import { hasFlag, printResult } from "../core/output";

export async function runScan(args: string[]): Promise<void> {
  const database = db();
  database.init();
  const json = hasFlag(args, "--json");
  const mock = hasFlag(args, "--mock");
  const sinceLast = hasFlag(args, "--since-last");
  const result = mock ? await scanMock(database) : await scanReal(database, { sinceLast });
  if (json) {
    printResult(result, true);
    return;
  }
  process.stdout.write(`扫描完成。\n新增样本：${result.inserted_samples}\n更新聚类：${result.updated_clusters}\n新增推荐：${result.created_recommendations}\n`);
  process.stdout.write(`通知：已发送 ${result.notifications_sent ?? 0} 条\n`);
  for (const warning of result.notification_warnings ?? []) {
    process.stdout.write(`通知提示：${warning}\n`);
  }
  if (!mock) process.stdout.write(`处理文件：${result.processed_files ?? 0}\n扫描模式：${sinceLast ? "增量" : "全量"}\n`);
}
