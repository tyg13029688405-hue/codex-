import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";

function shellQuote(value: string): string {
  if (/^[A-Za-z0-9_./:-]+$/.test(value)) return value;
  return `'${value.replaceAll("'", "'\\''")}'`;
}

function commandExists(command: string): boolean {
  try {
    execFileSync("sh", ["-lc", `command -v ${shellQuote(command)}`], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

export function resolveCompanionCommand(): string {
  if (process.env.SKILLSENSE_CLI_COMMAND?.trim()) return process.env.SKILLSENSE_CLI_COMMAND.trim();
  if (commandExists("skillsense")) return "skillsense";

  const argvScript = process.argv[1] ? path.resolve(process.argv[1]) : "";
  if (argvScript.endsWith(`${path.sep}cli.js`) && fs.existsSync(argvScript)) {
    return `${shellQuote(process.execPath)} ${shellQuote(argvScript)}`;
  }

  const localDistCli = path.resolve(process.cwd(), "dist", "cli.js");
  if (fs.existsSync(localDistCli)) return `${shellQuote(process.execPath)} ${shellQuote(localDistCli)}`;

  return "skillsense";
}

export function companionCommand(args: string): string {
  return `${resolveCompanionCommand()} ${args}`;
}
