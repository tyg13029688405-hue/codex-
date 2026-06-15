import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { Database, sqlQuote } from "./db";
import { Recommendation } from "../types";

export interface NotificationResult {
  sent: number;
  skipped: number;
  warnings: string[];
  backend?: string;
}

export interface NotificationSender {
  platform?: NodeJS.Platform;
  backend?: string;
  send(title: string, body: string): void;
}

interface NotificationRow {
  id: string;
}

const notificationType = "recommendation";
const terminalNotifierCommand = "terminal-notifier";

function jsString(value: string): string {
  return JSON.stringify(value.replaceAll("\n", " "));
}

function hasCommand(command: string): boolean {
  try {
    execFileSync("zsh", ["-lc", `command -v ${command}`], { stdio: ["ignore", "ignore", "ignore"] });
    return true;
  } catch {
    return false;
  }
}

export class MacOsNotificationSender implements NotificationSender {
  platform = process.platform;
  backend = "unavailable";

  send(title: string, body: string): void {
    if (process.platform !== "darwin") {
      throw new Error("当前系统不支持系统通知，MVP 仅支持 macOS。");
    }
    if (hasCommand(terminalNotifierCommand)) {
      try {
        execFileSync(terminalNotifierCommand, [
          "-title",
          title,
          "-message",
          body.replaceAll("\n", " "),
          "-group",
          "skillsense"
        ], { stdio: ["ignore", "ignore", "pipe"] });
        this.backend = "terminal-notifier";
        return;
      } catch {
        // Fall through to the built-in macOS script path below.
      }
    }
    const script = [
      "ObjC.import('Foundation');",
      "ObjC.import('AppKit');",
      "const notification = $.NSUserNotification.alloc.init;",
      `notification.title = ${jsString(title)};`,
      `notification.informativeText = ${jsString(body)};`,
      "$.NSUserNotificationCenter.defaultUserNotificationCenter.deliverNotification(notification);"
    ].join(" ");
    execFileSync("osascript", ["-l", "JavaScript", "-e", script], { stdio: ["ignore", "ignore", "pipe"] });
    this.backend = "macos-jxa-fallback";
  }
}

function startOfLocalDay(now: Date): string {
  const date = new Date(now);
  date.setHours(0, 0, 0, 0);
  return date.toISOString();
}

function sentToday(database: Database, now: Date): boolean {
  const row = database.get<NotificationRow>(`
    SELECT id FROM notification_events
    WHERE type = ${sqlQuote(notificationType)}
      AND status = 'sent'
      AND created_at >= ${sqlQuote(startOfLocalDay(now))}
    LIMIT 1
  `);
  return Boolean(row);
}

function sentForClusterRecently(database: Database, clusterId: string, now: Date): boolean {
  const cutoff = new Date(now.getTime() - 14 * 864e5).toISOString();
  const row = database.get<NotificationRow>(`
    SELECT id FROM notification_events
    WHERE type = ${sqlQuote(notificationType)}
      AND status = 'sent'
      AND cluster_id = ${sqlQuote(clusterId)}
      AND created_at >= ${sqlQuote(cutoff)}
    LIMIT 1
  `);
  return Boolean(row);
}

function recordNotification(database: Database, recommendation: Recommendation | null, title: string, body: string, status: "sent" | "failed", error: string | null, now: Date): void {
  database.exec(`
    INSERT INTO notification_events (id, recommendation_id, cluster_id, type, title, body, status, error, created_at)
    VALUES (${[
      randomUUID(),
      recommendation?.id ?? null,
      recommendation?.cluster_id ?? null,
      notificationType,
      title,
      body,
      status,
      error,
      now.toISOString()
    ].map(sqlQuote).join(", ")});
  `);
}

function notificationCopy(recommendation: Recommendation): { title: string; body: string } {
  if (recommendation.presentation_confidence === "low") {
    return {
      title: "SkillSense 发现可能可复用的工作流",
      body: "我可能没有完全识别准确，但检测到你最近多次在做类似任务。打开 Inbox 查看初步模板。"
    };
  }
  return {
    title: "SkillSense 发现可沉淀工作流",
    body: `${recommendation.title}，过去 7 天出现 ${recommendation.raw_count} 次。打开 Inbox 查看。`
  };
}

export function notifyForRecommendations(database: Database, recommendations: Recommendation[], options: { now?: Date; sender?: NotificationSender } = {}): NotificationResult {
  const now = options.now ?? new Date();
  const sender = options.sender ?? new MacOsNotificationSender();
  const result: NotificationResult = { sent: 0, skipped: 0, warnings: [] };

  if (process.env.SKILLSENSE_NOTIFICATIONS === "0" && !options.sender) {
    return { sent: 0, skipped: recommendations.length, warnings: [] };
  }

  for (const recommendation of recommendations) {
    if (recommendation.priority !== "high" || recommendation.status !== "pending") {
      result.skipped += 1;
      continue;
    }
    if (recommendation.title === "重复任务工作流") {
      result.skipped += 1;
      continue;
    }
    if (sentToday(database, now) || sentForClusterRecently(database, recommendation.cluster_id, now)) {
      result.skipped += 1;
      continue;
    }

    const copy = notificationCopy(recommendation);
    try {
      sender.send(copy.title, copy.body);
      recordNotification(database, recommendation, copy.title, copy.body, "sent", null, now);
      result.sent += 1;
      result.backend = sender.backend;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      recordNotification(database, recommendation, copy.title, copy.body, "failed", message, now);
      result.warnings.push(message);
    }
  }

  return result;
}

export function sendTestNotification(database: Database, sender: NotificationSender = new MacOsNotificationSender()): NotificationResult {
  const now = new Date();
  const title = "SkillSense 测试通知";
  const body = "通知功能可用。之后扫描发现高优先级推荐时会提醒你查看 Inbox。";
  try {
    sender.send(title, body);
    recordNotification(database, null, title, body, "sent", null, now);
    return { sent: 1, skipped: 0, warnings: [], backend: sender.backend };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    recordNotification(database, null, title, body, "failed", message, now);
    return { sent: 0, skipped: 0, warnings: [message], backend: sender.backend };
  }
}
