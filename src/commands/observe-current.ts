import { db } from "../core/db";
import { observeCurrent } from "../core/observe-current";
import { hasFlag, printResult } from "../core/output";

export async function runObserveCurrent(args: string[]): Promise<void> {
  const json = hasFlag(args, "--json");
  const database = db();
  database.init();
  const result = await observeCurrent(database);
  if (json) {
    printResult(result, true);
    return;
  }
  process.stdout.write(`本次观察到 ${result.observed_tasks} 个真实任务，更新 ${result.updated_clusters} 个工作流分组。\n`);
  if (result.observing_workflows.length === 0) {
    process.stdout.write("暂无新的观察中工作流。\n");
    return;
  }
  process.stdout.write("\n观察中：\n");
  result.observing_workflows.forEach((item, index) => {
    process.stdout.write(`${index + 1}. ${item.title}\n`);
    process.stdout.write(`   ${item.message}\n`);
  });
}
