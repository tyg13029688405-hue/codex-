#!/usr/bin/env node
import { runInit } from "./commands/init";
import { runDoctor } from "./commands/doctor";
import { runScan } from "./commands/scan";
import { runInbox } from "./commands/inbox";
import { runDraft } from "./commands/draft";
import { runCheck } from "./commands/check";
import { runInstall } from "./commands/install";
import { runDismiss, runIgnore } from "./commands/feedback";
import { runClear } from "./commands/clear";
import { runConfirmWorkflow } from "./commands/confirm-workflow";
import { runMetrics } from "./commands/metrics";
import { runEntry } from "./commands/entry";
import { runCodexReady } from "./commands/codex-ready";
import { runNotify } from "./commands/notify";
import { runCaptureLast } from "./commands/capture-last";
import { runCaptureConfirm } from "./commands/capture-confirm";
import { runBuildSkill } from "./commands/build-skill";
import { runBuildSkillConfirm } from "./commands/build-skill-confirm";
import { runObserveCurrent } from "./commands/observe-current";

function help(): void {
  process.stdout.write(`SkillSense CLI

Commands:
  skillsense init [--json]
  skillsense doctor [--codex-report] [--json]
  skillsense scan [--mock] [--since-last] [--json]
  skillsense inbox [--include-observing] [--json]
  skillsense draft <recommendation_id> [--enhance] [--json]
  skillsense check <draft_id> [--json]
  skillsense install <draft_id> [--agent codex|claude|all] [--json]
  skillsense dismiss <recommendation_id> [--json]
  skillsense ignore <recommendation_id> [--json]
  skillsense clear [--all|--drafts] [--json]
  skillsense confirm-workflow <id> ... [--json]  (deprecated)
  skillsense metrics [--json]
  skillsense entry [--print] [--json]
  skillsense codex-ready [--json]
  skillsense notify --test [--json]
  skillsense capture-last [--json]  (deprecated)
  skillsense capture-confirm <capture_id> [--json]  (deprecated)
  skillsense observe-current [--json]
  skillsense build-skill --last [--topic <topic>] [--no-ai] [--json]
  skillsense build-skill --recommendation <recommendation_id> [--json]
  skillsense build-skill-confirm <builder_id> [--name <text>] [--purpose <text>] [--use-when <a;b>] [--do-not-use-when <a;b>] [--inputs <a;b>] [--process <a;b>] [--output <a;b>] [--examples <input=>output>] [--json]
`);
}

async function main(): Promise<void> {
  const [command, ...args] = process.argv.slice(2);
  switch (command) {
    case "init":
      runInit(args.includes("--json"));
      break;
    case "doctor":
      runDoctor({ returnOnly: false, codexReport: args.includes("--codex-report"), json: args.includes("--json") });
      break;
    case "scan":
      await runScan(args);
      break;
    case "inbox":
      runInbox(args);
      break;
    case "draft":
      runDraft(args);
      break;
    case "check":
      runCheck(args);
      break;
    case "install":
      runInstall(args);
      break;
    case "dismiss":
      runDismiss(args);
      break;
    case "ignore":
      runIgnore(args);
      break;
    case "clear":
      runClear(args);
      break;
    case "confirm-workflow":
      runConfirmWorkflow(args);
      break;
    case "metrics":
      runMetrics(args);
      break;
    case "entry":
      runEntry(args);
      break;
    case "codex-ready":
      runCodexReady(args);
      break;
    case "notify":
      runNotify(args);
      break;
    case "capture-last":
      runCaptureLast(args);
      break;
    case "capture-confirm":
      runCaptureConfirm(args);
      break;
    case "observe-current":
      await runObserveCurrent(args);
      break;
    case "build-skill":
      await runBuildSkill(args);
      break;
    case "build-skill-confirm":
      runBuildSkillConfirm(args);
      break;
    case undefined:
    case "help":
    case "--help":
    case "-h":
      help();
      break;
    default:
      process.stderr.write(`未知命令：${command}\n\n`);
      help();
      process.exitCode = 1;
  }
}

main().catch((error) => {
  process.stderr.write(`${error instanceof Error ? error.stack : String(error)}\n`);
  process.exitCode = 1;
});
