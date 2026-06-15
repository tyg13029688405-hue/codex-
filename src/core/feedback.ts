import { randomUUID } from "node:crypto";
import { Database, sqlQuote } from "./db";

export function dismissRecommendation(database: Database, recommendationId: string): { message: string } {
  const rec = database.get<{ id: string; cluster_id: string }>(`SELECT id, cluster_id FROM recommendations WHERE id = ${sqlQuote(recommendationId)} LIMIT 1`);
  if (!rec) return { message: `未找到 recommendation: ${recommendationId}` };
  const now = new Date().toISOString();
  database.exec(`
    UPDATE recommendations SET status = 'dismissed', updated_at = ${sqlQuote(now)} WHERE id = ${sqlQuote(recommendationId)};
    INSERT INTO feedback_events (id, recommendation_id, cluster_id, type, created_at)
    VALUES (${[randomUUID(), recommendationId, rec.cluster_id, "dismiss", now].map(sqlQuote).join(", ")});
  `);
  return { message: "已忽略本次推荐。" };
}

export function ignoreRecommendation(database: Database, recommendationId: string): { message: string; ignored_until?: string } {
  const rec = database.get<{ id: string; cluster_id: string }>(`SELECT id, cluster_id FROM recommendations WHERE id = ${sqlQuote(recommendationId)} LIMIT 1`);
  const confirmation = !rec
    ? database.get<{ id: string; cluster_id: string }>(`SELECT id, cluster_id FROM workflow_confirmation_queue WHERE id = ${sqlQuote(recommendationId)} LIMIT 1`)
    : null;
  if (!rec && !confirmation) return { message: `未找到待处理项目: ${recommendationId}` };
  const target = rec ?? confirmation!;
  const now = new Date();
  const ignoredUntil = new Date(now.getTime() + 14 * 864e5).toISOString();
  database.exec(`
    UPDATE task_clusters SET ignored_until = ${sqlQuote(ignoredUntil)}, updated_at = ${sqlQuote(now.toISOString())} WHERE id = ${sqlQuote(target.cluster_id)};
    UPDATE recommendations SET status = 'dismissed', updated_at = ${sqlQuote(now.toISOString())} WHERE id = ${sqlQuote(recommendationId)};
    UPDATE workflow_confirmation_queue SET confirmation_status = 'ignored', updated_at = ${sqlQuote(now.toISOString())} WHERE id = ${sqlQuote(recommendationId)};
    INSERT INTO feedback_events (id, recommendation_id, cluster_id, type, created_at)
    VALUES (${[randomUUID(), recommendationId, target.cluster_id, "ignore", now.toISOString()].map(sqlQuote).join(", ")});
  `);
  return { message: "已在 14 天内屏蔽此类任务。", ignored_until: ignoredUntil };
}
