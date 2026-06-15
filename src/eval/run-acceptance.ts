import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { runEvaluation } from "./run-eval";
import { runAnchorFlow } from "./test-anchor-flow";
import { seedPaperConfirmationFixture } from "./test-confirmation-flow";
import { Database } from "../core/db";
import { listWorkflowConfirmationItems } from "../core/workflow-confirmation";
import { createDraft } from "../core/draft-generator";
import { buildSkillFromLastTask, buildSkillFromRecommendation, confirmSkillBuilder, extractTopicFromRequest, isTemplateSpecific, skillBuilderLowConfidenceIssues, validateSkillBuilderTemplate } from "../core/skill-builder";
import { installDraft } from "../core/installer";
import { entrySkillMarkdown } from "../core/entry-skill";
import { runEntry } from "../commands/entry";
import { runCodexReady } from "../commands/codex-ready";
import { runCaptureLast } from "../commands/capture-last";
import { runCaptureConfirm } from "../commands/capture-confirm";
import { parseExamples as parseConfirmExamples, splitList as splitConfirmList } from "../commands/build-skill-confirm";
import { runCodexAdapterFlow } from "./test-codex-adapter";
import { paths } from "../core/paths";
import { writeJson } from "../core/fs";
import { scanMock, scanReal } from "../core/scanner";
import { insertSample, refreshClusters } from "../core/scanner";
import { refreshRecommendations } from "../core/recommender";
import { probeCodexSessions } from "../adapters/codex";
import { listInbox, listInboxWithConfirmations } from "../core/inbox";
import { sqlQuote } from "../core/db";
import { notifyForRecommendations, sendTestNotification } from "../core/notifier";
import { Recommendation, TaskSample } from "../types";
import { computeQualityScore } from "../core/quality-score";
import {
  buildWorkflowPresentation,
  hasStrongConflict,
  readableLabel,
  sectionsForOutputGoal,
  selectTriggerAliases,
  titleForWorkflow,
  topConstraintHints
} from "../core/workflow-presentation";
import { checkDraftPath, checkSkillMarkdown } from "../core/quality-checker";
import { observeCurrent } from "../core/observe-current";

interface CheckResult {
  name: string;
  passed: boolean;
  actual?: unknown;
  expected?: unknown;
}

const forbiddenUiTerms = [
  "taxonomy",
  "alias",
  "classification",
  "category",
  "subtype",
  "unknown.other",
  "unclassified_repeated_pattern",
  "markdown_bullets"
];

function check(name: string, passed: boolean, actual?: unknown, expected?: unknown): CheckResult {
  return { name, passed, actual, expected };
}

function assertReport(report: any): CheckResult[] {
  const raw = report.raw_prompt_extraction;
  const pair = report.pairwise_matching;
  const rec = report.recommendation;
  return [
    check("Raw task_type accuracy", raw["task_type accuracy"] >= 0.8, raw["task_type accuracy"], ">= 0.8"),
    check("Raw output_goal accuracy", raw["output_goal accuracy"] >= 0.8, raw["output_goal accuracy"], ">= 0.8"),
    check("Raw input_dependency F1", raw["input_dependency F1"].f1 >= 0.7, raw["input_dependency F1"].f1, ">= 0.7"),
    check("Raw output_format F1", raw["output_format F1"].f1 >= 0.75, raw["output_format F1"].f1, ">= 0.75"),
    check("Raw constraint F1", raw["constraint F1"].f1 >= 0.6, raw["constraint F1"].f1, ">= 0.6"),
    check("Raw unknown rate", raw["unknown rate"] <= 0.3, raw["unknown rate"], "<= 0.3"),
    check("Raw quality_score MAE", raw["quality_score MAE"] <= 0.15, raw["quality_score MAE"], "<= 0.15"),
    check("Pairwise precision", pair.precision >= 0.85, pair.precision, ">= 0.85"),
    check("Pairwise recall", pair.recall >= 0.7, pair.recall, ">= 0.7"),
    check("Pairwise false positive rate", pair.false_positive_rate <= 0.15, pair.false_positive_rate, "<= 0.15"),
    check("Recommendation precision", rec.precision >= 0.8, rec.precision, ">= 0.8"),
    check("Recommendation recall", rec.recall >= 0.6, rec.recall, ">= 0.6"),
    check("Recommendation false positives", rec.false_recommendations.length === 0, rec.false_recommendations.length, 0)
  ];
}

async function assertAnchorFlow(tmp: string): Promise<CheckResult[]> {
  const result: any = await runAnchorFlow(path.join(tmp, "anchor.sqlite"));
  return [
    check("Anchor strong reference inherits", result.strong_followup.is_anchor_followup === true && result.strong_followup.inherited_from_anchor === true, result.strong_followup),
    check("Anchor weak reference is observation only", result.weak_followup.is_possible_anchor_followup === true && result.weak_followup.inherited_from_anchor === false, result.weak_followup),
    check("Anchor new task does not inherit", result.new_task.inherited_from_anchor === false && result.new_task.is_anchor_followup === false, result.new_task),
    check("Anchor ambiguity is not forced", result.ambiguous_followup.anchor_resolution === "ambiguous" && result.ambiguous_followup.inherited_from_anchor === false, result.ambiguous_followup),
    check("Anchor repeated unclear workflow enters recommendation review", result.recommendation_count === 1 && result.recommendation_stage === "needs_confirmation", result)
  ];
}

async function assertCodexAdapterFlow(tmp: string): Promise<CheckResult[]> {
  const fixture = path.resolve(__dirname, "..", "..", "fixtures", "codex", "rollout-synthetic-skillsense.jsonl");
  const result: any = await runCodexAdapterFlow(path.join(tmp, "codex-adapter.sqlite"), fixture);
  const rows = result.stored_rows ?? [];
  const anchor = rows[0];
  const followup = rows[1];
  const newTask = rows[2];
  return [
    check("Codex adapter parses rollout turns", result.parsed_samples === 3 && result.inserted_samples === 3, { parsed: result.parsed_samples, inserted: result.inserted_samples }),
    check("Codex adapter stores session reference only", typeof result.first_session_ref === "string" && result.first_session_ref.startsWith("codex://"), result.first_session_ref),
    check("Codex adapter detects workflow anchor", Boolean(anchor?.is_workflow_anchor), anchor),
    check("Codex adapter inherits strong followup", Boolean(followup?.is_anchor_followup) && Boolean(followup?.inherited_from_anchor), followup),
    check("Codex adapter does not inherit new task", !Boolean(newTask?.is_anchor_followup) && !Boolean(newTask?.inherited_from_anchor), newTask),
    check("Codex adapter captures tool behavior", Boolean(anchor?.used_tools) && Boolean(anchor?.ran_commands), anchor)
  ];
}

function assertCodexProbeFlow(): CheckResult[] {
  const fixtureDir = path.resolve(__dirname, "..", "..", "fixtures", "codex");
  const report = probeCodexSessions([fixtureDir]);
  const serialized = JSON.stringify(report);
  return [
    check("Codex probe finds rollout files", report.rollout_files_found === 1 && report.parseable_files === 1, report),
    check("Codex probe counts task signals", report.task_samples_found === 3 && report.workflow_anchors_found === 1 && report.anchor_followups_found === 1, report),
    check("Codex probe does not expose prompt text", !serialized.includes("论文结构优化助手") && !serialized.includes("按照以上要求继续"), report)
  ];
}

async function assertIncrementalScan(tmp: string): Promise<CheckResult[]> {
  const fixtureDir = path.resolve(__dirname, "..", "..", "fixtures", "codex");
  writeJson(paths.config, {
    version: 1,
    agents: {
      codex: { enabled: true, session_paths: [fixtureDir] },
      claude: { enabled: false, transcript_paths: [] }
    },
    model: { provider: "none" }
  });
  const database = new Database(path.join(tmp, "incremental-scan.sqlite"));
  database.init();
  const full = await scanReal(database, { sinceLast: false });
  const incremental = await scanReal(database, { sinceLast: true });
  return [
    check("Full Codex scan processes fixture", full.processed_files === 1 && full.inserted_samples === 3, full),
    check("Incremental Codex scan skips unchanged files", incremental.processed_files === 0 && incremental.inserted_samples === 0, incremental)
  ];
}

async function assertRecommendationCopy(tmp: string): Promise<CheckResult[]> {
  const database = new Database(path.join(tmp, "recommendation-copy.sqlite"));
  database.init();
  await scanMock(database);
  const items = listInbox(database, true);
  const badTitles = items
    .map((item) => item.title)
    .filter((title) => /workflow|reusability_score|[a-z]+_[a-z]+|[a-z]+\.[a-z]+/i.test(title));
  const badReasons = items
    .map((item) => item.reason ?? "")
    .filter((reason) => /reusability_score|reusable workflow|taxonomy|alias|unknown\.other/i.test(reason));
  const draft = createDraft(database, items[0].id);
  const markdown = draft.path ? fs.readFileSync(path.join(draft.path, "SKILL.md"), "utf8") : "";
  const internalTerms = markdown.match(/\b[a-z]+_[a-z]+(?:\.[a-z0-9_]+)+\b|\b[a-z]+(?:_[a-z0-9]+){2,}\b|reusability_score|workflow pattern|unknown\.other|taxonomy|classification/gi) ?? [];
  return [
    check("Recommendation copy is user-facing", items.length > 0 && badTitles.length === 0 && badReasons.length === 0, { count: items.length, badTitles, badReasons }),
    check("Recommendation draft hides internal terms", Boolean(draft.draft_id) && (draft.quality_check as any)?.passed === true && internalTerms.length === 0, { draft, internalTerms })
  ];
}

function assertInboxDeduplication(tmp: string): CheckResult[] {
  const database = new Database(path.join(tmp, "inbox-dedupe.sqlite"));
  database.init();
  const now = new Date().toISOString();
  for (const [clusterId, rawCount] of [["cluster_a", 3], ["cluster_b", 4]] as const) {
    database.exec(`
      INSERT INTO task_clusters (
        id, agent, workspace_hash, task_type, label, representative_sample_id,
        common_pattern_json, variation_points_json, reusability_score, avg_structure_similarity,
        sample_count, high_quality_count, last_seen_at, ignored_until, created_at, updated_at
      ) VALUES (${[
        clusterId,
        "codex",
        "workspace",
        "research.evaluate_tradeoff",
        "方案权衡分析工作流",
        null,
        null,
        null,
        0.9,
        0.9,
        rawCount,
        rawCount,
        now,
        null,
        now,
        now
      ].map(sqlQuote).join(", ")});
      INSERT INTO recommendations (
        id, cluster_id, title, status, priority, reason, raw_count, high_quality_count, window_start, window_end, created_at, updated_at
      ) VALUES (${[
        `rec_${clusterId}`,
        clusterId,
        "方案权衡分析工作流",
        "pending",
        "high",
        "高频出现、任务结构相似、交互质量稳定，适合沉淀成可复用工作流。",
        rawCount,
        rawCount,
        now,
        now,
        now,
        now
      ].map(sqlQuote).join(", ")});
    `);
  }
  const items = listInbox(database);
  return [
    check("Inbox deduplicates repeated workflow recommendations", items.length === 1 && items[0].raw_count === 7 && items[0].duplicate_count === 2, items),
    check("Inbox recommendation exposes confirmation actions", Boolean(items[0]?.actions?.some((action) => action.action === "build-skill" && action.command.includes("build-skill --recommendation"))) && Boolean(items[0]?.actions?.some((action) => action.action === "ignore")), items[0]?.actions)
  ];
}

function assertInboxObservingDefault(tmp: string): CheckResult[] {
  const database = new Database(path.join(tmp, "inbox-observing.sqlite"));
  database.init();
  const now = new Date().toISOString();
  for (const [clusterId, status, title] of [
    ["cluster_pending", "pending", "需求优化工作流"],
    ["cluster_observing", "observing", "功能开发工作流"]
  ] as const) {
    database.exec(`
      INSERT INTO task_clusters (
        id, agent, workspace_hash, task_type, label, representative_sample_id,
        common_pattern_json, variation_points_json, reusability_score, avg_structure_similarity,
        sample_count, high_quality_count, last_seen_at, ignored_until, created_at, updated_at
      ) VALUES (${[
        clusterId,
        "codex",
        "workspace",
        clusterId === "cluster_pending" ? "product_pm.refine_requirement" : "code_generation.write_feature",
        title,
        null,
        null,
        null,
        0.9,
        0.9,
        3,
        3,
        now,
        null,
        now,
        now
      ].map(sqlQuote).join(", ")});
      INSERT INTO recommendations (
        id, cluster_id, title, status, priority, reason, raw_count, high_quality_count, window_start, window_end, created_at, updated_at
      ) VALUES (${[
        `rec_${clusterId}`,
        clusterId,
        title,
        status,
        status === "pending" ? "high" : "low",
        status === "pending" ? "高频出现、任务结构相似、交互质量稳定，适合沉淀成可复用工作流。" : "24 小时内短期密集重复，但稳定性证据还不够，建议先观察。",
        3,
        3,
        now,
        now,
        now,
        now
      ].map(sqlQuote).join(", ")});
    `);
  }
  const defaults = listInbox(database);
  const withObserving = listInbox(database, true);
  const observing = withObserving.find((item) => item.status === "observing");
  return [
    check("Inbox hides observing items by default", defaults.length === 1 && defaults[0].status === "pending" && withObserving.length === 2, { defaults, withObserving }),
    check("Observing items do not expose draft action", Boolean(observing) && !(observing?.actions ?? []).some((action) => action.action === "draft"), observing?.actions)
  ];
}

async function assertObserveCurrentFlow(tmp: string): Promise<CheckResult[]> {
  const sessionDir = path.join(tmp, "observe-current-sessions");
  writeObserveCurrentRolloutFixture(sessionDir);
  const database = new Database(path.join(tmp, "observe-current.sqlite"));
  database.init();
  const result = await observeCurrent(database, { sessionPaths: [sessionDir] });
  const inbox = listInboxWithConfirmations(database, true);
  const observing = inbox.observing_workflows[0];
  const serialized = JSON.stringify({ result, inbox });
  return [
    check("Observe-current records repeated current tasks", result.status === "ok" && result.observed_tasks === 2 && result.observing_workflows.length === 1, result),
    check("Observe-current filters SkillSense command noise", !serialized.includes("observe-current --json") && !serialized.includes("沉淀为 skill"), serialized),
    check("Inbox exposes observing workflows separately", inbox.recommendations.length === 0 && inbox.observing_workflows.length === 1, inbox),
    check("Observing workflow exposes manual build action", observing?.title === "简历修改相关任务" && observing.actions.some((action) => action.label === "手动沉淀" && action.command.includes('build-skill --last --topic')), observing),
    check("Observing workflow uses three-stage field", listInbox(database, true).some((item) => item.workflow_stage === "observing"), listInbox(database, true))
  ];
}

function assertConfirmationFlow(tmp: string): CheckResult[] {
  const dbPath = path.join(tmp, "confirmation.sqlite");
  const database = new Database(dbPath);
  seedPaperConfirmationFixture(database);
  const items = listWorkflowConfirmationItems(database);
  const inboxView = listInboxWithConfirmations(database);
  return [
    check("Legacy confirmation queue no longer creates new items", items.length === 0, items),
    check("Inbox no longer exposes workflow confirmation queue", !("workflow_confirmations" in inboxView), inboxView)
  ];
}

function insertDraftRow(database: Database, draftId: string, draftPath: string, quality: unknown = { passed: true }, status = "created"): void {
  const now = new Date().toISOString();
  database.exec(`
    INSERT INTO drafts (id, recommendation_id, path, status, agent_targets, quality_check_json, created_at, updated_at)
    VALUES (${[
      draftId,
      "rec_install_acceptance",
      draftPath,
      status,
      JSON.stringify(["codex"]),
      JSON.stringify(quality),
      now,
      now
    ].map(sqlQuote).join(", ")});
  `);
}

function assertInstallFlow(tmp: string): CheckResult[] {
  const installRoot = path.join(tmp, "codex-skills");
  process.env.SKILLSENSE_CODEX_SKILL_ROOT = installRoot;
  const database = new Database(path.join(tmp, "install.sqlite"));
  database.init();

  const goodDraftId = "draft_install_acceptance";
  const goodDraftPath = path.join(tmp, "install-draft");
  fs.mkdirSync(goodDraftPath, { recursive: true });
  fs.writeFileSync(path.join(goodDraftPath, "SKILL.md"), `# 安装验证工作流

## Description
当用户需要验证 SkillSense 安装链路时使用。
触发词包括：安装验证、验证 skill 安装、检查安装链路。

## Instructions
执行此 skill 前，用户需要提供：
- 需要安装的草稿

执行步骤：
1. 检查草稿结构
2. 写入目标 skill 目录
3. 遇到同名 skill 时停止覆盖

输出格式：
- 安装结果
- 阻塞原因
- 后续检查事项

## Examples
输入：请安装这个草稿。
输出：安装完成。
`, "utf8");
  insertDraftRow(database, goodDraftId, goodDraftPath, { passed: true }, "ready");

  const firstInstall = installDraft(database, goodDraftId, "codex");
  const installedFile = path.join(installRoot, "安装验证工作流", "SKILL.md");
  const duplicateDraftId = "draft_install_duplicate_acceptance";
  const duplicateDraftPath = path.join(tmp, "install-duplicate-draft");
  fs.mkdirSync(duplicateDraftPath, { recursive: true });
  fs.writeFileSync(path.join(duplicateDraftPath, "SKILL.md"), fs.readFileSync(path.join(goodDraftPath, "SKILL.md"), "utf8"), "utf8");
  insertDraftRow(database, duplicateDraftId, duplicateDraftPath, { passed: true }, "ready");
  const secondInstall = installDraft(database, duplicateDraftId, "codex");

  const badDraftId = "draft_bad_acceptance";
  const badDraftPath = path.join(tmp, "bad-install-draft");
  fs.mkdirSync(badDraftPath, { recursive: true });
  fs.writeFileSync(path.join(badDraftPath, "SKILL.md"), "# 坏草稿\n\n缺少必要章节。\n", "utf8");
  insertDraftRow(database, badDraftId, badDraftPath, { passed: true }, "ready");
  const badInstall = installDraft(database, badDraftId, "codex");

  const reviewDraftId = "draft_review_acceptance";
  const reviewDraftPath = path.join(tmp, "review-install-draft");
  fs.mkdirSync(reviewDraftPath, { recursive: true });
  fs.writeFileSync(path.join(reviewDraftPath, "SKILL.md"), fs.readFileSync(path.join(goodDraftPath, "SKILL.md"), "utf8"), "utf8");
  insertDraftRow(database, reviewDraftId, reviewDraftPath, { passed: true }, "needs_review");
  const reviewInstall = installDraft(database, reviewDraftId, "codex");

  const entry = entrySkillMarkdown();
  const entryDir = path.join(installRoot, "skillsense");
  fs.mkdirSync(entryDir, { recursive: true });
  fs.writeFileSync(path.join(entryDir, "SKILL.md"), entry, "utf8");
  const writes: string[] = [];
  const originalWrite = process.stdout.write.bind(process.stdout);
  try {
    (process.stdout.write as any) = (chunk: string) => {
      writes.push(String(chunk));
      return true;
    };
    runEntry(["--print", "--json"]);
  } finally {
    (process.stdout.write as any) = originalWrite;
  }
  const entryStatus = JSON.parse(writes.join(""));
  writes.length = 0;
  try {
    (process.stdout.write as any) = (chunk: string) => {
      writes.push(String(chunk));
      return true;
    };
    runCodexReady(["--json"]);
  } finally {
    (process.stdout.write as any) = originalWrite;
  }
  const codexReady = JSON.parse(writes.join(""));
  return [
    check("Install writes Codex skill file", firstInstall.installed.includes(installedFile) && fs.existsSync(installedFile), firstInstall),
    check("Install blocks same-name overwrite", secondInstall.installed.length === 0 && secondInstall.blocked.some((item) => item.includes("同名 skill 已存在")), secondInstall),
    check("Install blocks invalid draft", badInstall.installed.length === 0 && badInstall.blocked.includes("quality_check"), badInstall),
    check("Install blocks draft that is not ready", reviewInstall.installed.length === 0 && reviewInstall.blocked.includes("draft_not_ready"), reviewInstall),
    check("Entry skill allowlist uses main workflow", entry.includes("observe-current --json") && entry.includes("build-skill --recommendation") && !entry.includes("workflow_confirmations"), entry),
    check("Entry skill includes Codex-visible metadata", entry.startsWith("---\nname: skillsense\n") && entry.includes("description:"), entry.slice(0, 160)),
    check("Entry command reports current installed entry", entryStatus.codex.current === true && entryStatus.markdown.includes("workflow_stage") && entryStatus.markdown.includes("inbox --include-observing --json"), entryStatus),
    check("Entry next steps use executable command", entryStatus.next_steps.some((step: string) => step.includes("dist/cli.js init") || step.includes("skillsense init")), entryStatus.next_steps),
    check("Codex ready command verifies entry and CLI", codexReady.ready === true && codexReady.codex_entry_skill.current === true && codexReady.companion_cli.inbox_json_ok === true, codexReady)
  ];
}

function notificationRecommendation(overrides: Partial<Recommendation> = {}): Recommendation {
  const now = new Date("2026-06-07T10:00:00.000Z").toISOString();
  return {
    id: overrides.id ?? "rec_notify_acceptance",
    cluster_id: overrides.cluster_id ?? "cluster_notify_acceptance",
    title: overrides.title ?? "提示词优化工作流",
    status: overrides.status ?? "pending",
    priority: overrides.priority ?? "high",
    reason: overrides.reason ?? "高频出现、任务结构相似、交互质量稳定，适合沉淀成可复用工作流。",
    presentation_confidence: overrides.presentation_confidence ?? "high",
    confirmation_issues_json: overrides.confirmation_issues_json ?? null,
    sample_summary_json: overrides.sample_summary_json ?? null,
    raw_count: overrides.raw_count ?? 3,
    high_quality_count: overrides.high_quality_count ?? 3,
    window_start: overrides.window_start ?? "2026-06-01T10:00:00.000Z",
    window_end: overrides.window_end ?? now,
    created_at: overrides.created_at ?? now,
    updated_at: overrides.updated_at ?? now
  };
}

function assertNotificationFlow(tmp: string): CheckResult[] {
  const database = new Database(path.join(tmp, "notifications.sqlite"));
  database.init();
  const sent: Array<{ title: string; body: string }> = [];
  const sender = {
    send(title: string, body: string) {
      sent.push({ title, body });
    }
  };
  const now = new Date("2026-06-07T10:00:00.000Z");
  const first = notifyForRecommendations(database, [notificationRecommendation()], { now, sender });
  const sameDay = notifyForRecommendations(database, [notificationRecommendation({ id: "rec_same_day", cluster_id: "cluster_other" })], { now: new Date("2026-06-07T12:00:00.000Z"), sender });
  const sameCluster = notifyForRecommendations(database, [notificationRecommendation({ id: "rec_same_cluster" })], { now: new Date("2026-06-09T10:00:00.000Z"), sender });
  const lowConfidence = notifyForRecommendations(database, [notificationRecommendation({ id: "rec_low_confidence", cluster_id: "cluster_low_confidence", presentation_confidence: "low" })], {
    now: new Date("2026-06-09T12:00:00.000Z"),
    sender
  });
  const observing = notifyForRecommendations(database, [notificationRecommendation({ id: "rec_low", cluster_id: "cluster_low", status: "observing", priority: "low" })], { now: new Date("2026-06-10T10:00:00.000Z"), sender });
  const failing = notifyForRecommendations(database, [notificationRecommendation({ id: "rec_fail", cluster_id: "cluster_fail" })], {
    now: new Date("2026-06-11T10:00:00.000Z"),
    sender: {
      send() {
        throw new Error("notification unavailable");
      }
    }
  });
  const testDb = new Database(path.join(tmp, "notification-test.sqlite"));
  testDb.init();
  const testNotification = sendTestNotification(testDb, sender);
  const events = database.query<{ status: string; error: string | null }>("SELECT status, error FROM notification_events ORDER BY created_at ASC");
  return [
    check("Notification sends first high-priority recommendation", first.sent === 1 && sent[0]?.title.includes("SkillSense") && sent[0]?.body.includes("过去 7 天出现 3 次"), { first, sent }),
    check("Notification throttles same-day repeats", sameDay.sent === 0 && sameDay.skipped === 1, sameDay),
    check("Notification throttles same cluster for 14 days", sameCluster.sent === 0 && sameCluster.skipped === 1, sameCluster),
    check("Notification sends low-confidence light reminder", lowConfidence.sent === 1 && sent.some((item) => item.title.includes("可能可复用") && item.body.includes("初步模板")), { lowConfidence, sent }),
    check("Notification skips observing recommendations", observing.sent === 0 && observing.skipped === 1, observing),
    check("Notification failure is warning only", failing.sent === 0 && failing.warnings.length === 1 && events.some((event) => event.status === "failed" && event.error?.includes("notification unavailable")), { failing, events }),
    check("Notification test command core sends test notification", testNotification.sent === 1, testNotification)
  ];
}

function writeCodexRolloutFixture(dir: string): string {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, "rollout-capture.jsonl");
  const lines = [
    { type: "session_meta", payload: { id: "capture-session", cwd: "/Users/gangjiang/Documents/skillsense", timestamp: "2026-06-10T10:00:00.000Z" }, timestamp: "2026-06-10T10:00:00.000Z" },
    {
      type: "response_item",
      timestamp: "2026-06-10T10:00:01.000Z",
      payload: {
        type: "message",
        role: "user",
        content: [
          { type: "input_text", text: "请把这个 PR 做一次详细审查，重点看 correctness、边界条件、潜在 bug，并按严重程度列出建议。我要一份可以直接贴到评审里的结果。" }
        ]
      }
    },
    {
      type: "response_item",
      timestamp: "2026-06-10T10:00:02.000Z",
      payload: {
        type: "message",
        role: "assistant",
        content: [
          { type: "output_text", text: "总体判断：这次变更整体可行，但存在空输入边界风险。\n主要发现：...\n建议：补充分支判断并增加测试。" }
        ]
      }
    },
    {
      type: "response_item",
      timestamp: "2026-06-10T10:05:00.000Z",
      payload: {
        type: "message",
        role: "user",
        content: [
          { type: "input_text", text: "继续" }
        ]
      }
    },
    {
      type: "response_item",
      timestamp: "2026-06-10T10:05:01.000Z",
      payload: {
        type: "message",
        role: "assistant",
        content: [
          { type: "output_text", text: "继续补充评审意见。" }
        ]
      }
    }
  ];
  fs.writeFileSync(file, `${lines.map((line) => JSON.stringify(line)).join("\n")}\n`, "utf8");
  return file;
}

function assertCaptureFlow(tmp: string): CheckResult[] {
  const sessionDir = path.join(tmp, "codex-sessions");
  writeCodexRolloutFixture(sessionDir);
  writeJson(paths.config, {
    version: 1,
    agents: {
      codex: { enabled: true, session_paths: [sessionDir] },
      claude: { enabled: false, transcript_paths: [] }
    },
    model: { provider: "none" }
  });

  const database = new Database(path.join(tmp, "capture.sqlite"));
  database.init();
  const writes: string[] = [];
  const originalWrite = process.stdout.write.bind(process.stdout);
  try {
    (process.stdout.write as any) = (chunk: string) => {
      writes.push(String(chunk));
      return true;
    };
    runCaptureLast(["--json"]);
  } finally {
    (process.stdout.write as any) = originalWrite;
  }
  const captureLastResult = JSON.parse(writes.join(""));
  writes.length = 0;
  try {
    (process.stdout.write as any) = (chunk: string) => {
      writes.push(String(chunk));
      return true;
    };
    runCaptureConfirm(["legacy_capture_id", "--json"]);
  } finally {
    (process.stdout.write as any) = originalWrite;
  }
  const captureConfirmResult = JSON.parse(writes.join(""));
  const drafts = database.query<{ id: string }>("SELECT id FROM drafts");

  return [
    check("Capture-last is deprecated", captureLastResult.status === "deprecated" && captureLastResult.message.includes("build-skill --last"), captureLastResult),
    check("Capture-confirm is deprecated", captureConfirmResult.status === "deprecated" && captureConfirmResult.message.includes("build-skill-confirm"), captureConfirmResult),
    check("Deprecated capture commands do not create drafts", drafts.length === 0, drafts)
  ];
}

function writeStyleRolloutFixture(dir: string): string {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, "rollout-style.jsonl");
  const lines = [
    { type: "session_meta", payload: { id: "style-session", cwd: "/Users/gangjiang/Documents/skillsense", timestamp: "2026-06-10T12:00:00.000Z" }, timestamp: "2026-06-10T12:00:00.000Z" },
    {
      type: "response_item",
      timestamp: "2026-06-10T12:00:01.000Z",
      payload: {
        type: "message",
        role: "user",
        content: [
          { type: "input_text", text: "去掉AI的奉承，建立平等、犀利的对话风格。交流原则：严禁无端夸奖，平等协作，语气简洁、真诚、落地。不讨好。直言不讳。回答风格：直接给核心判断，讲透最关键的1-3个点，不堆砌背景。" }
        ]
      }
    },
    {
      type: "response_item",
      timestamp: "2026-06-10T12:00:02.000Z",
      payload: {
        type: "message",
        role: "assistant",
        content: [
          { type: "output_text", text: "收到。我会采用更直接、平等、克制赞美的回答方式，先给核心判断，再展开关键问题。" }
        ]
      }
    }
  ];
  fs.writeFileSync(file, `${lines.map((line) => JSON.stringify(line)).join("\n")}\n`, "utf8");
  return file;
}

function writeSkillsenseNoiseRolloutFixture(dir: string): string {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, "rollout-noise.jsonl");
  const lines = [
    { type: "session_meta", payload: { id: "noise-session", cwd: "/Users/gangjiang/Documents/skillsense", timestamp: "2026-06-10T13:00:00.000Z" }, timestamp: "2026-06-10T13:00:00.000Z" },
    {
      type: "response_item",
      timestamp: "2026-06-10T13:00:01.000Z",
      payload: {
        type: "message",
        role: "user",
        content: [
          { type: "input_text", text: "请帮我优化这份 PM 简历，重点看项目经历、影响力表达、指标量化和岗位匹配度，最后给出可以直接修改的建议。" }
        ]
      }
    },
    {
      type: "response_item",
      timestamp: "2026-06-10T13:00:02.000Z",
      payload: {
        type: "message",
        role: "assistant",
        content: [
          { type: "output_text", text: "核心判断：这份简历需要强化影响力和指标表达。建议先调整项目经历，再优化岗位关键词。" }
        ]
      }
    },
    {
      type: "response_item",
      timestamp: "2026-06-10T13:05:00.000Z",
      payload: {
        type: "message",
        role: "user",
        content: [
          { type: "input_text", text: "[$skillsense] 把刚才的流程沉淀成skill，build-skill-confirm builder_id --json" }
        ]
      }
    },
    {
      type: "response_item",
      timestamp: "2026-06-10T13:05:01.000Z",
      payload: {
        type: "message",
        role: "assistant",
        content: [
          { type: "output_text", text: "已生成六段式模板。" }
        ]
      }
    }
  ];
  fs.writeFileSync(file, `${lines.map((line) => JSON.stringify(line)).join("\n")}\n`, "utf8");
  return file;
}

function writeTopicRolloutFixture(dir: string): string {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, "rollout-topic.jsonl");
  const lines = [
    { type: "session_meta", payload: { id: "topic-session", cwd: "/Users/gangjiang/Documents/skillsense", timestamp: "2026-06-10T15:00:00.000Z" }, timestamp: "2026-06-10T15:00:00.000Z" },
    {
      type: "response_item",
      timestamp: "2026-06-10T15:00:01.000Z",
      payload: {
        type: "message",
        role: "user",
        content: [
          { type: "input_text", text: "请帮我做简历修改，重点优化产品经理项目经历，把表达改成 STAR 法则，并突出指标量化、用户价值和岗位匹配。" }
        ]
      }
    },
    {
      type: "response_item",
      timestamp: "2026-06-10T15:00:02.000Z",
      payload: {
        type: "message",
        role: "assistant",
        content: [
          { type: "output_text", text: "我会先识别项目背景、动作和结果，再重写为产品经理简历 bullet，最后补充可量化指标建议。" }
        ]
      }
    },
    {
      type: "response_item",
      timestamp: "2026-06-10T15:10:01.000Z",
      payload: {
        type: "message",
        role: "user",
        content: [
          { type: "input_text", text: "请检查这个项目的 CI 配置，看看 GitHub Actions 里的构建、缓存和测试步骤有没有问题。" }
        ]
      }
    },
    {
      type: "response_item",
      timestamp: "2026-06-10T15:10:02.000Z",
      payload: {
        type: "message",
        role: "assistant",
        content: [
          { type: "output_text", text: "CI 配置需要重点检查缓存 key、测试命令和构建触发条件。" }
        ]
      }
    }
  ];
  fs.writeFileSync(file, `${lines.map((line) => JSON.stringify(line)).join("\n")}\n`, "utf8");
  return file;
}

function writeObserveCurrentRolloutFixture(dir: string): string {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, "rollout-observe-current.jsonl");
  const lines = [
    { type: "session_meta", payload: { id: "observe-current-session", cwd: "/Users/gangjiang/Documents/skillsense", timestamp: "2026-06-10T16:00:00.000Z" }, timestamp: "2026-06-10T16:00:00.000Z" },
    {
      type: "response_item",
      timestamp: "2026-06-10T16:00:01.000Z",
      payload: {
        type: "message",
        role: "user",
        content: [
          { type: "input_text", text: "请帮我做简历修改，重点优化产品经理实习经历，把表达改成 STAR 法则，并突出指标量化和岗位匹配度。" }
        ]
      }
    },
    {
      type: "response_item",
      timestamp: "2026-06-10T16:00:02.000Z",
      payload: {
        type: "message",
        role: "assistant",
        content: [
          { type: "output_text", text: "建议先识别项目背景、产品动作和结果，再改写成简洁的产品经理简历 bullet。" }
        ]
      }
    },
    {
      type: "response_item",
      timestamp: "2026-06-10T16:08:01.000Z",
      payload: {
        type: "message",
        role: "user",
        content: [
          { type: "input_text", text: "继续做简历修改，这次帮我优化另一个产品经理项目经历，删掉空泛职责，突出用户价值和量化成果。" }
        ]
      }
    },
    {
      type: "response_item",
      timestamp: "2026-06-10T16:08:02.000Z",
      payload: {
        type: "message",
        role: "assistant",
        content: [
          { type: "output_text", text: "这段经历可以压缩职责描述，改成问题背景、关键动作和量化结果三部分。" }
        ]
      }
    },
    {
      type: "response_item",
      timestamp: "2026-06-10T16:12:01.000Z",
      payload: {
        type: "message",
        role: "user",
        content: [
          { type: "input_text", text: "[$skillsense] observe-current --json，把刚才的流程沉淀为 skill" }
        ]
      }
    },
    {
      type: "response_item",
      timestamp: "2026-06-10T16:12:02.000Z",
      payload: {
        type: "message",
        role: "assistant",
        content: [
          { type: "output_text", text: "已观察当前会话。" }
        ]
      }
    }
  ];
  fs.writeFileSync(file, `${lines.map((line) => JSON.stringify(line)).join("\n")}\n`, "utf8");
  return file;
}

async function assertSkillBuilderFlow(tmp: string): Promise<CheckResult[]> {
  const sessionDir = path.join(tmp, "skill-builder-sessions");
  const sessionFile = writeCodexRolloutFixture(sessionDir);
  writeJson(paths.config, {
    version: 1,
    agents: {
      codex: { enabled: true, session_paths: [sessionDir] },
      claude: { enabled: false, transcript_paths: [] }
    },
    model: { provider: "none" }
  });

  const database = new Database(path.join(tmp, "skill-builder.sqlite"));
  database.init();
  const start: any = await buildSkillFromLastTask(database, { disableAi: true });
  const row = start.builder_id ? database.get<{ status: string; template_json: string; missing_fields_json: string; source_session_ref: string | null }>(`SELECT status, template_json, missing_fields_json, source_session_ref FROM skill_builder_sessions WHERE id = ${sqlQuote(start.builder_id)} LIMIT 1`) : null;
  const confirm: any = start.builder_id ? confirmSkillBuilder(database, start.builder_id) : { status: "missing" };
  const draftRow = confirm.draft_id ? database.get<{ source: string; recommendation_id: string; status: string; draft_suggestions_json: string | null }>(`SELECT source, recommendation_id, status, draft_suggestions_json FROM drafts WHERE id = ${sqlQuote(confirm.draft_id)} LIMIT 1`) : null;
  const markdown = confirm.path ? fs.readFileSync(path.join(confirm.path, "SKILL.md"), "utf8") : "";
  const checkResult = confirm.draft_id ? checkDraftPath(confirm.path) : null;

  const weakId = "builder-weak";
  const weakTemplate = {
    name: "弱模板",
    purpose: "",
    triggers: { use_when: [], do_not_use_when: [] },
    inputs: [],
    process: ["确认任务目标"],
    output: [],
    examples: []
  };
  const now = new Date().toISOString();
  database.exec(`
    INSERT INTO skill_builder_sessions (id, source, source_session_ref, template_json, missing_fields_json, status, draft_id, created_at, updated_at)
    VALUES (${[
      weakId,
      "manual",
      "manual://weak",
      JSON.stringify(weakTemplate),
      JSON.stringify(validateSkillBuilderTemplate(weakTemplate).missing_fields),
      "needs_more_info",
      null,
      now,
      now
    ].map(sqlQuote).join(", ")});
  `);
  const weakConfirm: any = confirmSkillBuilder(database, weakId);
  const weakDrafts = database.query<{ id: string }>(`SELECT id FROM drafts WHERE recommendation_id = ${sqlQuote(`build-skill:${weakId}`)}`);
  const noExampleId = "builder-no-example";
  const noExampleTemplate = {
    name: "代码审查工作流",
    purpose: "当用户需要审查代码变更并获得结构化建议时使用。",
    triggers: {
      use_when: ["用户明确要求审查代码变更，并希望按风险或影响组织发现。"],
      do_not_use_when: ["用户只是要求解释代码，或没有提供待审查材料。"]
    },
    inputs: ["代码变更"],
    process: ["确认待审查对象和关注维度", "按正确性、风险和边界条件逐项检查", "按影响程度组织发现并给出建议"],
    output: ["总体判断", "主要发现", "建议"],
    examples: []
  };
  database.exec(`
    INSERT INTO skill_builder_sessions (id, source, source_session_ref, template_json, missing_fields_json, status, draft_id, created_at, updated_at)
    VALUES (${[
      noExampleId,
      "manual",
      "manual://no-example",
      JSON.stringify(noExampleTemplate),
      JSON.stringify(validateSkillBuilderTemplate(noExampleTemplate).missing_fields),
      "needs_confirmation",
      null,
      now,
      now
    ].map(sqlQuote).join(", ")});
  `);
  const noExampleConfirm: any = confirmSkillBuilder(database, noExampleId);
  const serializedFixture = fs.readFileSync(sessionFile, "utf8");

  const styleDir = path.join(tmp, "skill-builder-style-sessions");
  writeStyleRolloutFixture(styleDir);
  writeJson(paths.config, {
    version: 1,
    agents: {
      codex: { enabled: true, session_paths: [styleDir] },
      claude: { enabled: false, transcript_paths: [] }
    },
    model: { provider: "none" }
  });
  const styleDatabase = new Database(path.join(tmp, "skill-builder-style.sqlite"));
  styleDatabase.init();
  const styleStart: any = await buildSkillFromLastTask(styleDatabase, {
    refiner: {
      async refine(input) {
        return {
          template: {
            ...input.ruleTemplate,
            name: "平等犀利对话风格工作流",
            purpose: "当用户希望 agent 采用少奉承、直接、平等、重判断的交流风格时使用。",
            triggers: {
              use_when: [
                "用户明确要求减少奉承、避免讨好，采用直接、中立、专业的回应方式。",
                "用户提供了回答风格、交流原则或长期对话偏好的约束。"
              ],
              do_not_use_when: [
                "用户需要情绪安慰、鼓励式陪伴或礼貌社交回复。",
                "用户只是要求完成普通写作、翻译、总结或代码任务，没有要求改变交流风格。"
              ]
            },
            inputs: ["用户希望遵守的交流原则", "需要避免的表达方式", "期望的回答密度、语气和展开程度"],
            process: [
              "先判断用户问题或观点的核心是否成立，不用奉承开场",
              "如果存在逻辑问题、遗漏或更优方案，直接指出并说明原因",
              "围绕最关键的 1-3 个点展开，避免堆砌背景和过度解释",
              "保持语气平等、简洁、真诚、专业，不讨好也不刻意尖锐"
            ],
            output: ["核心判断", "关键问题或改进点", "必要依据", "下一步建议"],
            examples: []
          },
          refinement: {
            mode: "ai",
            confidence: 0.86,
            changed_fields: ["name", "purpose", "triggers", "process", "output"],
            review_notes: ["规则模板误判为提示词优化，已改为对话风格指令类 skill。"]
          }
        };
      }
    }
  });

  const noiseDir = path.join(tmp, "skill-builder-noise-sessions");
  writeSkillsenseNoiseRolloutFixture(noiseDir);
  writeJson(paths.config, {
    version: 1,
    agents: {
      codex: { enabled: true, session_paths: [noiseDir] },
      claude: { enabled: false, transcript_paths: [] }
    },
    model: { provider: "none" }
  });
  const noiseDatabase = new Database(path.join(tmp, "skill-builder-noise.sqlite"));
  noiseDatabase.init();
  const noiseStart: any = await buildSkillFromLastTask(noiseDatabase, { disableAi: true });
  const noiseRow = noiseStart.builder_id ? noiseDatabase.get<{ source_session_ref: string | null }>(`SELECT source_session_ref FROM skill_builder_sessions WHERE id = ${sqlQuote(noiseStart.builder_id)} LIMIT 1`) : null;

  const topicDir = path.join(tmp, "skill-builder-topic-sessions");
  writeTopicRolloutFixture(topicDir);
  writeJson(paths.config, {
    version: 1,
    agents: {
      codex: { enabled: true, session_paths: [topicDir] },
      claude: { enabled: false, transcript_paths: [] }
    },
    model: { provider: "none" }
  });
  const topicDatabase = new Database(path.join(tmp, "skill-builder-topic.sqlite"));
  topicDatabase.init();
  const topicStart: any = await buildSkillFromLastTask(topicDatabase, { disableAi: true, topic: "简历修改" });
  const topicFallback: any = await buildSkillFromLastTask(topicDatabase, { disableAi: true, topic: "作文评分" });
  const ciStart: any = await buildSkillFromLastTask(topicDatabase, { disableAi: true });

  const suspiciousTemplate = {
    name: "简历优化工作流",
    purpose: "当用户需要优化简历并获得结构化建议时使用。",
    triggers: {
      use_when: ["用户要求优化简历。"],
      do_not_use_when: ["用户没有提供简历内容。"]
    },
    inputs: ["CI 配置"],
    process: ["识别核心目标", "整理修改建议", "输出结果"],
    output: ["build-skill-confirm builder_id --json"],
    examples: []
  };
  const suspiciousIssues = skillBuilderLowConfidenceIssues(suspiciousTemplate);
  const genericLaunchTemplate = {
    name: "发布计划工作流",
    purpose: "当用户提到 launch 等表达，并提供相应材料时使用。",
    triggers: { use_when: ["用户提到 launch。"], do_not_use_when: ["目标不明确。"] },
    inputs: ["设计说明"],
    process: ["确认目标", "处理输入", "输出结果"],
    output: ["总体结果", "关键发现", "建议"],
    examples: []
  };
  const specificResumeTemplate = {
    name: "产品经理简历优化工作流",
    purpose: "优化产品经理相关简历经历，使表达更清晰、更具体、更有结果感。",
    triggers: { use_when: ["用户要求优化产品经理简历经历。"], do_not_use_when: ["普通语法润色。"] },
    inputs: ["原始简历文本", "目标岗位方向", "可量化成果"],
    process: ["确认目标岗位", "分析经历表达", "输出修改建议"],
    output: ["3 条以内简历 bullet", "每条包含小标题", "体现问题背景、关键动作和结果"],
    examples: []
  };

  const overrideId = "builder-override";
  const overrideTemplate = {
    name: "主动沉淀工作流",
    purpose: "处理任务。",
    triggers: { use_when: ["用户要求处理任务。"], do_not_use_when: ["目标不明确。"] },
    inputs: ["CLI 配置"],
    process: ["确认目标", "处理输入", "输出结果"],
    output: ["build-skill-confirm"],
    examples: []
  };
  database.exec(`
    INSERT INTO skill_builder_sessions (id, source, source_session_ref, template_json, missing_fields_json, refinement_json, status, draft_id, created_at, updated_at)
    VALUES (${[
      overrideId,
      "manual",
      "manual://override",
      JSON.stringify(overrideTemplate),
      JSON.stringify(validateSkillBuilderTemplate(overrideTemplate).missing_fields),
      null,
      "needs_confirmation",
      null,
      now,
      now
    ].map(sqlQuote).join(", ")});
  `);
  const overrideConfirm: any = confirmSkillBuilder(database, overrideId, {
    name: "产品经理简历优化工作流",
    purpose: "当用户需要优化 PM 简历并获得可执行修改建议时使用。",
    inputs: ["PM 简历原文", "目标岗位信息"],
    output: ["总体判断", "项目经历修改建议", "指标量化建议"],
    useWhen: ["用户要求优化 PM 简历。"],
    doNotUseWhen: ["用户只是要求普通语法润色。"],
    process: ["确认目标岗位和简历材料", "识别经历表达中的弱点", "按影响力和匹配度给出修改建议"]
  });
  const overrideMarkdown = overrideConfirm.path ? fs.readFileSync(path.join(overrideConfirm.path, "SKILL.md"), "utf8") : "";

  const exampleCleanId = "builder-example-clean";
  database.exec(`
    INSERT INTO skill_builder_sessions (id, source, source_session_ref, template_json, missing_fields_json, refinement_json, status, draft_id, created_at, updated_at)
    VALUES (${[
      exampleCleanId,
      "manual",
      "manual://example-clean",
      JSON.stringify(specificResumeTemplate),
      JSON.stringify(validateSkillBuilderTemplate(specificResumeTemplate).missing_fields),
      null,
      "needs_confirmation",
      null,
      now,
      now
    ].map(sqlQuote).join(", ")});
  `);
  const exampleCleanConfirm: any = confirmSkillBuilder(database, exampleCleanId, {
    examples: parseConfirmExamples("输入：原始经历=>输出：优化后的 bullet")
  });
  const exampleCleanMarkdown = exampleCleanConfirm.path ? fs.readFileSync(path.join(exampleCleanConfirm.path, "SKILL.md"), "utf8") : "";

  const emptyOverrideId = "builder-empty-override";
  database.exec(`
    INSERT INTO skill_builder_sessions (id, source, source_session_ref, template_json, missing_fields_json, refinement_json, status, draft_id, created_at, updated_at)
    VALUES (${[
      emptyOverrideId,
      "manual",
      "manual://empty-override",
      JSON.stringify(overrideTemplate),
      JSON.stringify(validateSkillBuilderTemplate(overrideTemplate).missing_fields),
      null,
      "needs_confirmation",
      null,
      now,
      now
    ].map(sqlQuote).join(", ")});
  `);
  const emptyOverrideConfirm: any = confirmSkillBuilder(database, emptyOverrideId, {
    purpose: "",
    inputs: [],
    output: []
  });
  const emptyOverrideMarkdown = emptyOverrideConfirm.path ? fs.readFileSync(path.join(emptyOverrideConfirm.path, "SKILL.md"), "utf8") : "";

  const missingOutputId = "builder-missing-output";
  const missingOutputTemplate = {
    name: "待补充输出工作流",
    purpose: "用于验证缺少输出格式时不会生成草稿。",
    triggers: { use_when: ["用户要求验证模板。"], do_not_use_when: ["信息不足。"] },
    inputs: ["测试输入"],
    process: ["确认输入", "处理输入", "返回结果"],
    output: [],
    examples: []
  };
  database.exec(`
    INSERT INTO skill_builder_sessions (id, source, source_session_ref, template_json, missing_fields_json, refinement_json, status, draft_id, created_at, updated_at)
    VALUES (${[
      missingOutputId,
      "manual",
      "manual://missing-output",
      JSON.stringify(missingOutputTemplate),
      JSON.stringify(validateSkillBuilderTemplate(missingOutputTemplate).missing_fields),
      null,
      "needs_confirmation",
      null,
      now,
      now
    ].map(sqlQuote).join(", ")});
  `);
  const missingOutputConfirm: any = confirmSkillBuilder(database, missingOutputId);

  const noExampleQuality = noExampleConfirm.path ? checkDraftPath(noExampleConfirm.path) : null;
  if (noExampleConfirm.draft_id && noExampleQuality?.passed) {
    database.exec(`UPDATE drafts SET status = 'ready', quality_check_json = ${sqlQuote(JSON.stringify(noExampleQuality))} WHERE id = ${sqlQuote(noExampleConfirm.draft_id)};`);
  }
  process.env.SKILLSENSE_CODEX_SKILL_ROOT = path.join(tmp, "skill-builder-install-skills");
  const noExampleInstall = noExampleConfirm.draft_id ? installDraft(database, noExampleConfirm.draft_id, "codex") : { installed: [], blocked: ["missing"] };

  return [
    check("Skill Builder starts from latest complete task", start.status === "needs_confirmation" && Boolean(start.builder_id) && start.template?.process?.length >= 3 && start.template?.output?.length >= 2, start),
    check("Skill Builder skips low-info followup", row?.source_session_ref === "codex://capture-session/1" && serializedFixture.includes("继续"), row),
    check("Skill Builder returns six-part template", Boolean(start.template?.purpose) && start.template?.triggers?.use_when?.length > 0 && start.template?.inputs?.length > 0 && start.template?.process?.length >= 3 && start.template?.output?.length >= 2 && Array.isArray(start.template?.examples), start.template),
    check("Skill Builder confirm creates draft", confirm.status === "draft_created" && confirm.used_overrides === false && Boolean(confirm.draft_id) && draftRow?.source === "user_built" && draftRow?.recommendation_id === `build-skill:${start.builder_id}` && draftRow?.status === "needs_review", { confirm, draftRow }),
    check("Skill Builder examples missing is non-blocking", noExampleConfirm.status === "draft_created" && noExampleConfirm.missing_fields.includes("examples"), noExampleConfirm),
    check("Skill Builder markdown uses six-part skeleton", markdown.includes("## Purpose") && markdown.includes("## When to Use") && markdown.includes("## Required Inputs") && markdown.includes("## Process") && markdown.includes("## Output Format") && markdown.includes("## Examples"), markdown),
    check("Skill Builder does not leak full prompt or paths", !markdown.includes("请把这个 PR 做一次详细审查，重点看 correctness、边界条件、潜在 bug，并按严重程度列出建议。我要一份可以直接贴到评审里的结果。") && !/\/Users\//.test(markdown), markdown),
    check("Skill Builder check can mark draft ready", checkResult?.passed === true, checkResult),
    check("Skill Builder weak template needs confirmation", weakConfirm.status === "needs_confirmation" && weakDrafts.length === 0 && weakConfirm.errors.includes("缺少用途") && weakConfirm.errors.includes("缺少输入材料"), { weakConfirm, weakDrafts }),
    check("Skill Builder semantic refiner corrects communication style prompt", styleStart.template?.name === "平等犀利对话风格工作流" && styleStart.template?.output.includes("核心判断") && styleStart.refinement?.mode === "ai" && styleStart.refinement.changed_fields.includes("purpose"), styleStart),
    check("Skill Builder skips SkillSense command noise", noiseStart.status === "needs_confirmation" && noiseRow?.source_session_ref === "codex://noise-session/1", { noiseStart, noiseRow }),
    check("Skill Builder no longer uses resume-specific core template", noiseStart.template?.name !== "产品经理简历优化工作流" && !noiseStart.template?.inputs.includes("原始简历经历文本"), noiseStart.template),
    check("Skill Builder extracts topic from user request", extractTopicFromRequest("把以上关于简历修改的部分沉淀为 skill") === "简历修改", extractTopicFromRequest("把以上关于简历修改的部分沉淀为 skill")),
    check("Skill Builder topic selects related context over latest unrelated task", topicStart.topic === "简历修改" && topicStart.template?.name === "简历修改工作流" && topicStart.template?.purpose.includes("简历修改") && !topicStart.template?.purpose.includes("CI 配置") && !topicStart.template?.inputs.some((item: string) => /CI 配置|终端输出|网页文章/.test(item)), topicStart),
    check("Skill Builder topic fallback returns editable template", topicFallback.confidence === "low" && topicFallback.template?.name === "作文评分工作流" && topicFallback.template?.inputs.length > 0 && topicFallback.issues?.includes("topic_low_match"), topicFallback),
    check("Skill Builder does not globally filter CI config tasks", ciStart.template?.purpose.includes("CI 配置") || ciStart.template?.inputs.some((item: string) => item.includes("CI") || item.includes("配置")), ciStart.template),
    check("Skill Builder low confidence detects suspicious inputs and tool output", suspiciousIssues.includes("inputs_suspicious") && suspiciousIssues.includes("output_contains_tool_text"), suspiciousIssues),
    check("Skill Builder template specificity downgrades generic template", !isTemplateSpecific(genericLaunchTemplate) && skillBuilderLowConfidenceIssues(genericLaunchTemplate).includes("template_too_generic"), { genericLaunchTemplate, issues: skillBuilderLowConfidenceIssues(genericLaunchTemplate) }),
    check("Skill Builder template specificity accepts concrete resume template", isTemplateSpecific(specificResumeTemplate), specificResumeTemplate),
    check("Skill Builder low confidence still returns six-part template", noiseStart.confidence === "high" || (noiseStart.template?.purpose && noiseStart.template?.inputs.length && noiseStart.template?.process.length >= 3 && noiseStart.template?.output.length), noiseStart),
    check("Skill Builder confirm overrides fields", overrideConfirm.status === "draft_created" && overrideConfirm.used_overrides === true && overrideMarkdown.includes("PM 简历原文") && overrideMarkdown.includes("项目经历修改建议") && !overrideMarkdown.includes("CLI 配置") && !overrideMarkdown.includes("build-skill-confirm"), { overrideConfirm, overrideMarkdown }),
    check("Skill Builder confirm parses english and chinese semicolons", JSON.stringify(splitConfirmList("A;B；C")) === JSON.stringify(["A", "B", "C"]), splitConfirmList("A;B；C")),
    check("Skill Builder confirm empty overrides do not replace stored fields", emptyOverrideConfirm.status === "draft_created" && emptyOverrideConfirm.used_overrides === false && emptyOverrideMarkdown.includes("处理任务。") && emptyOverrideMarkdown.includes("CLI 配置"), { emptyOverrideConfirm, emptyOverrideMarkdown }),
    check("Skill Builder confirm missing output asks for confirmation", missingOutputConfirm.status === "needs_confirmation" && missingOutputConfirm.errors.includes("缺少输出格式"), missingOutputConfirm),
    check("Skill Builder confirm examples do not duplicate labels", exampleCleanConfirm.status === "draft_created" && exampleCleanMarkdown.includes("输入：\n原始经历") && exampleCleanMarkdown.includes("输出：\n优化后的 bullet") && !exampleCleanMarkdown.includes("输出：\n输出："), { exampleCleanConfirm, exampleCleanMarkdown }),
    check("Skill Builder missing examples does not block ready install after check", noExampleQuality?.passed === true && noExampleInstall.installed.length > 0, { noExampleQuality, noExampleInstall })
  ];
}

function codeReviewSample(id: string, daysAgo: number, hourOffset: number): TaskSample {
  const occurred = new Date(Date.now() - daysAgo * 864e5 + hourOffset * 36e5);
  const base = {
    id,
    agent: "codex" as const,
    thread_id: `thread-${id}`,
    source_session_id: `session-${id}`,
    task_type: "code_review",
    prompt_length_bucket: "medium" as const,
    has_context: true,
    has_output_format: true,
    turn_count: 2,
    has_revision_signal: false,
    used_tools: true,
    produced_output: true,
    wrote_files: false,
    ran_commands: false,
    completion_confidence: "high" as const,
    workspace_hash: "presentation-workspace",
    occurred_at: occurred.toISOString(),
    session_ref: "请做代码 review，review diff 并检查代码里的 correctness bug，按严重程度给建议。",
    created_at: occurred.toISOString()
  };
  return { ...base, quality_score: computeQualityScore(base) };
}

async function assertWorkflowPresentationE2E(tmp: string): Promise<CheckResult[]> {
  process.env.SKILLSENSE_CODEX_SKILL_ROOT = path.join(tmp, "presentation-e2e-skills");
  const database = new Database(path.join(tmp, "presentation-e2e.sqlite"));
  database.init();
  for (let i = 0; i < 5; i += 1) insertSample(database, codeReviewSample(`presentation-review-${i + 1}`, 6 - i, 0));
  await refreshClusters(database);
  const recommendations = refreshRecommendations(database);
  const inbox = listInbox(database);
  const item = inbox[0];
  const builder = buildSkillFromRecommendation(database, item.id);
  const builderConfirm: any = builder.builder_id
    ? confirmSkillBuilder(database, builder.builder_id, {
      name: "代码审查工作流",
      purpose: "审查代码变更中的正确性、边界条件和潜在风险，并输出可执行建议。",
      inputs: ["代码变更", "相关代码文件"],
      output: ["总体判断", "主要发现", "影响", "建议"]
    })
    : { status: "missing" };
  const draft = createDraft(database, item.id);
  const markdown = draft.path ? fs.readFileSync(path.join(draft.path, "SKILL.md"), "utf8") : "";
  const builderMarkdown = builderConfirm.path ? fs.readFileSync(path.join(builderConfirm.path, "SKILL.md"), "utf8") : "";
  const install = draft.draft_id ? installDraft(database, draft.draft_id, "codex") : { installed: [], blocked: [], message: "no draft" };
  const presentation = item.presentation;
  const triggerAliases = presentation?.triggers ?? [];
  const forbidden = /\b[a-z]+_[a-z]+(?:\.[a-z0-9_]+)+\b|\b[a-z]+(?:_[a-z0-9]+){2,}\b|unknown\.other|taxonomy|classification|相关材料/gi;
  return [
    check("Presentation E2E creates recommendation", recommendations.length === 1 && item.status === "pending", { recommendations, item }),
    check("Presentation E2E inbox routes to editable confirmation", item.actions?.[0]?.action === "build-skill" && item.actions[0].command.includes("build-skill --recommendation"), item.actions),
    check("Presentation E2E recommendation becomes six-part template", builder.status === "needs_confirmation" && builder.template?.name === "代码审查工作流" && builder.template.inputs.length > 0 && builder.template.output.length >= 3, builder),
    check("Presentation E2E confirmed template creates draft", builderConfirm.status === "draft_created" && builderMarkdown.includes("## Purpose") && builderMarkdown.includes("代码变更") && builderMarkdown.includes("总体判断"), { builderConfirm, builderMarkdown }),
    check("Presentation E2E has readable title", item.title !== "重复任务工作流" && item.title === "代码审查工作流", item.title),
    check("Presentation E2E exposes stable inputs outputs and triggers", Boolean(presentation) && presentation!.inputRequirements.length > 0 && presentation!.outputSections.length >= 3 && presentation!.triggerConfidence === "high" && triggerAliases.every((alias) => ["review 当前分支", "review diff", "代码 review", "检查代码", "correctness bug"].includes(alias)), presentation),
    check("Presentation E2E draft is ready", draft.status === "ready" && (draft.quality_check as any)?.passed === true, draft),
    check("Presentation E2E draft is user-readable", !forbidden.test(markdown) && markdown.includes("- 代码变更") && markdown.includes("- 总体判断") && markdown.includes("- 主要发现") && markdown.includes("review diff"), markdown),
    check("Presentation E2E install succeeds only after ready", install.installed.length === 1, install)
  ];
}

function assertWorkflowPresentationFallbackE2E(tmp: string): CheckResult[] {
  const database = new Database(path.join(tmp, "presentation-fallback.sqlite"));
  database.init();
  const now = new Date("2026-06-07T10:00:00.000Z").toISOString();
  const pattern = {
    task_type: { category: "unknown", subtype: "other" },
    input_dependencies: [],
    output_goal: { category: "unknown", subtype: "other" },
    output_formats: [],
    tool_behaviors: [],
    fixed_contexts: [],
    constraints: []
  };
  database.exec(`
    INSERT INTO task_clusters (
      id, agent, workspace_hash, task_type, label, representative_sample_id,
      common_pattern_json, variation_points_json, reusability_score, avg_structure_similarity,
      sample_count, high_quality_count, last_seen_at, ignored_until, created_at, updated_at
    ) VALUES (${[
      "cluster_fallback_e2e",
      "codex",
      "workspace",
      "unknown.other",
      "重复任务工作流",
      null,
      JSON.stringify(pattern),
      JSON.stringify([]),
      0.9,
      0.9,
      3,
      3,
      now,
      null,
      now,
      now
    ].map(sqlQuote).join(", ")});
    INSERT INTO recommendations (
      id, cluster_id, title, status, priority, reason, raw_count, high_quality_count, window_start, window_end, created_at, updated_at
    ) VALUES (${[
      "rec_fallback_e2e",
      "cluster_fallback_e2e",
      "重复任务工作流",
      "pending",
      "high",
      "高频出现、任务结构相似、交互质量稳定，适合沉淀成可复用工作流。",
      3,
      3,
      now,
      now,
      now,
      now
    ].map(sqlQuote).join(", ")});
  `);
  const sent: Array<{ title: string; body: string }> = [];
  const notification = notifyForRecommendations(database, [notificationRecommendation({ id: "rec_fallback_e2e", cluster_id: "cluster_fallback_e2e", title: "重复任务工作流" })], {
    now: new Date("2026-06-07T10:00:00.000Z"),
    sender: { send(title: string, body: string) { sent.push({ title, body }); } }
  });
  const draft = createDraft(database, "rec_fallback_e2e");
  const install = draft.draft_id ? installDraft(database, draft.draft_id, "codex") : { installed: [], blocked: [], message: "no draft" };
  const inbox = listInbox(database)[0];
  const builder = buildSkillFromRecommendation(database, "rec_fallback_e2e");
  return [
    check("Fallback E2E does not notify vague workflow", notification.sent === 0 && notification.skipped === 1 && sent.length === 0, { notification, sent }),
    check("Fallback E2E inbox routes to template review", inbox.actions?.[0]?.label === "查看模板" && inbox.actions[0].command.includes("build-skill --recommendation"), inbox.actions),
    check("Fallback E2E still returns editable six-part template", builder.status === "needs_confirmation" && (builder.template?.inputs.length ?? 0) > 0 && (builder.template?.process.length ?? 0) >= 3 && (builder.template?.output.length ?? 0) >= 2, builder),
    check("Fallback E2E draft needs review", draft.status === "needs_review" && (draft.quality_check as any)?.passed === false, draft),
    check("Fallback E2E install is blocked", install.installed.length === 0 && install.blocked.includes("draft_not_ready"), install),
    check("Fallback E2E inbox asks for review", inbox.presentation?.needsReviewReasons.includes("title_fallback") === true, inbox.presentation)
  ];
}

function assertWorkflowPresentationUnits(): CheckResult[] {
  const aliases = {
    "code_quality.code_review": ["代码 review", "review diff", "检查代码", "分析"],
    "product_pm.analyze_feedback": ["分析", "分析用户反馈"]
  };
  const selected = selectTriggerAliases({
    taskType: "code_quality.code_review",
    prompts: [
      "请代码 review 这个 review diff，并检查代码。",
      "代码 review 一下，review diff，检查代码。",
      "继续代码 review，review diff，检查代码。",
      "帮我代码 review，review diff，检查代码。",
      "代码 review 当前分支，review diff，检查代码。"
    ],
    aliasesByTaskType: aliases
  });
  const presentation = buildWorkflowPresentation({
    taskType: "code_quality.code_review",
    commonPattern: {
      task_type: { category: "code_quality", subtype: "code_review" },
      input_dependencies: [{ category: "code", subtype: "code_diff" }],
      output_goal: { category: "analysis_report", subtype: "review_report" },
      output_formats: [{ category: "markdown", subtype: "markdown_bullets" }],
      tool_behaviors: [],
      fixed_contexts: [],
      constraints: ["include_fix_suggestions", "rank_by_severity"]
    },
    prompts: ["代码 review review diff 检查代码", "代码 review review diff 检查代码", "代码 review review diff 检查代码", "代码 review review diff 检查代码", "代码 review review diff 检查代码"],
    aliasesByTaskType: aliases,
    constraintStats: [
      { name: "rank_by_severity", count: 5, coverage: 1 },
      { name: "include_fix_suggestions", count: 4, coverage: 0.8 }
    ]
  });
  const readyMarkdown = `# 代码审查工作流

## Description
当用户需要处理代码审查时使用。
触发词包括：代码 review、review diff、检查代码。
不适用于：一次性探索。

## Instructions
执行此 skill 前，用户需要提供：
- 代码变更

输出格式：
- 总体判断
- 主要发现
- 建议

## Examples
输入：请 review diff。
输出：总体判断、主要发现和建议。
`;
  const badMarkdown = readyMarkdown.replace("# 代码审查工作流", "# 重复任务工作流").replace("输出：总体判断、主要发现和建议。", "<!-- 建议补充真实示例后再安装。当前任务类型还没有预置示例。 -->");
  return [
    check("Presentation title is readable", titleForWorkflow("code_quality.code_review") === "代码审查工作流" && titleForWorkflow("missing") === "重复任务工作流"),
    check("Presentation readable label hides unknown", readableLabel({ category: "code", subtype: "code_diff" }) === "代码变更" && readableLabel({ category: "unknown", subtype: "other" }) === ""),
    check("Presentation readable labels cover external docs and CI config", readableLabel({ category: "repo_context", subtype: "ci_config" }) === "CI 配置" && readableLabel({ category: "external_context", subtype: "web_article" }) === "网页文章" && readableLabel({ category: "ui_context", subtype: "accessibility_requirement" }) === "可访问性要求"),
    check("Presentation output sections are concrete", sectionsForOutputGoal({ category: "analysis_report", subtype: "review_report" }).length >= 3),
    check("Presentation constraints sort by coverage", topConstraintHints([{ name: "include_fix_suggestions", count: 2, coverage: 0.5 }, { name: "rank_by_severity", count: 4, coverage: 1 }])[0] === "按严重程度从高到低排列"),
    check("Presentation trigger aliases are alias-only filtered", selected.confidence === "high" && selected.triggers.includes("代码 review") && !selected.triggers.includes("分析"), selected),
    check("Presentation conflict filter removes short shared aliases", hasStrongConflict("分析", "code_quality.code_review", aliases) === true),
    check("WorkflowPresentation combines fields", presentation.title === "代码审查工作流" && presentation.inputRequirements.includes("代码变更") && presentation.outputSections.includes("总体判断") && presentation.needsReviewReasons.length === 0 && presentation.sampleSummary[0].startsWith("常见动作："), presentation),
    check("Workflow title resolves launch plan to Chinese", titleForWorkflow("product_pm.create_launch_plan") === "发布计划制定工作流", titleForWorkflow("product_pm.create_launch_plan")),
    check("Quality checker accepts ready markdown", checkSkillMarkdown(readyMarkdown).passed === true, checkSkillMarkdown(readyMarkdown)),
    check("Quality checker rejects fallback placeholders", checkSkillMarkdown(badMarkdown).passed === false, checkSkillMarkdown(badMarkdown))
  ];
}

async function main(): Promise<void> {
  process.env.SKILLSENSE_NOTIFICATIONS = "0";
  const fixturesRoot = process.argv[2] ?? process.env.SKILLSENSE_EVAL_DIR ?? path.resolve(__dirname, "..", "..", "fixtures", "eval");
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "skillsense-acceptance-"));
  const report = runEvaluation(fixturesRoot);
  const checks = [
    ...assertReport(report),
    ...(await assertAnchorFlow(tmp)),
    ...(await assertCodexAdapterFlow(tmp)),
    ...assertCodexProbeFlow(),
    ...(await assertIncrementalScan(tmp)),
    ...(await assertRecommendationCopy(tmp)),
    ...assertInboxDeduplication(tmp),
    ...assertInboxObservingDefault(tmp),
    ...(await assertObserveCurrentFlow(tmp)),
    ...assertConfirmationFlow(tmp),
    ...assertInstallFlow(tmp),
    ...assertNotificationFlow(tmp),
    ...(await assertSkillBuilderFlow(tmp)),
    ...assertWorkflowPresentationUnits(),
    ...(await assertWorkflowPresentationE2E(tmp)),
    ...assertWorkflowPresentationFallbackE2E(tmp)
  ];
  const failed = checks.filter((item) => !item.passed);
  process.stdout.write(`${JSON.stringify({ ok: failed.length === 0, checks, report }, null, 2)}\n`);
  if (failed.length > 0) process.exitCode = 1;
}

main().catch((error) => {
  process.stderr.write(`${error instanceof Error ? error.stack : String(error)}\n`);
  process.exitCode = 1;
});
