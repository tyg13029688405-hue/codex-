import { db } from "../core/db";
import { confirmSkillBuilder, SkillBuilderExample } from "../core/skill-builder";
import { hasFlag, printResult } from "../core/output";

function optionValue(args: string[], flag: string): string | undefined {
  const index = args.indexOf(flag);
  if (index < 0) return undefined;
  const value = args[index + 1];
  return value && !value.startsWith("--") ? value : undefined;
}

function cleanExampleLabel(value: string): string {
  return value
    .replace(/^输入[:：]/, "")
    .replace(/^输出[:：]/, "")
    .trim();
}

export function splitList(value: string | undefined): string[] | undefined {
  if (value === undefined) return undefined;
  return value.split(/[;；]/).map((item) => item.trim()).filter(Boolean);
}

export function parseExamples(value: string | undefined): SkillBuilderExample[] | undefined {
  if (value === undefined) return undefined;
  const trimmed = value.trim();
  if (!trimmed) return [];
  return trimmed.split(/[;；]/).map((item) => item.trim()).filter(Boolean).map((item) => {
    const [input, output] = item.includes("=>") ? item.split("=>", 2) : item.split("输出：", 2);
    return {
      input: cleanExampleLabel(input ?? ""),
      output: cleanExampleLabel(output ?? "示例输出待补充")
    };
  }).filter((item) => item.input);
}

export function runBuildSkillConfirm(args: string[]): void {
  const json = hasFlag(args, "--json");
  if (hasFlag(args, "--help") || hasFlag(args, "-h")) {
    printResult(`Usage:
  skillsense build-skill-confirm <builder_id> [--name <text>] [--purpose <text>] [--use-when <a;b>] [--do-not-use-when <a;b>] [--inputs <a;b>] [--process <a;b>] [--output <a;b>] [--examples <input=>output>] [--json]

All override fields are optional. List fields accept English or Chinese semicolons.`, false);
    return;
  }
  const id = args.find((arg) => !arg.startsWith("--"));
  if (!id) {
    printResult({ status: "missing_id", message: "请提供 builder_id。" }, json);
    return;
  }
  const database = db();
  database.init();
  printResult(confirmSkillBuilder(database, id, {
    name: optionValue(args, "--name"),
    purpose: optionValue(args, "--purpose"),
    useWhen: splitList(optionValue(args, "--use-when")),
    doNotUseWhen: splitList(optionValue(args, "--do-not-use-when")),
    triggers: splitList(optionValue(args, "--triggers")),
    inputs: splitList(optionValue(args, "--inputs")),
    process: splitList(optionValue(args, "--process")),
    output: splitList(optionValue(args, "--output")),
    examples: parseExamples(optionValue(args, "--examples"))
  }), json);
}
