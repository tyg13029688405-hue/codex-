import path from "node:path";
import { Database } from "../core/db";
import { parseCodexRollout } from "../adapters/codex";
import { insertSample, refreshClusters } from "../core/scanner";
import { refreshRecommendations } from "../core/recommender";
import { listInbox } from "../core/inbox";

export async function runCodexAdapterFlow(dbPath: string, fixturePath: string): Promise<Record<string, unknown>> {
  const samples = parseCodexRollout(fixturePath);
  const database = new Database(dbPath);
  database.init();
  let inserted = 0;
  for (const sample of samples) {
    if (insertSample(database, sample)) inserted += 1;
  }
  await refreshClusters(database);
  refreshRecommendations(database);
  const rows = database.query<any>("SELECT id, is_workflow_anchor, is_anchor_followup, inherited_from_anchor, workflow_anchor_id, session_ref, task_type, used_tools, ran_commands FROM task_samples ORDER BY occurred_at ASC");
  const inbox = listInbox(database, true);
  return {
    parsed_samples: samples.length,
    inserted_samples: inserted,
    stored_rows: rows,
    recommendation_count: inbox.length,
    first_session_ref: rows[0]?.session_ref,
    fixture_path: fixturePath
  };
}

if (require.main === module) {
  const dbPath = process.argv[2];
  const fixturePath = process.argv[3] ?? path.resolve(__dirname, "..", "..", "fixtures", "codex", "rollout-synthetic-skillsense.jsonl");
  runCodexAdapterFlow(dbPath, fixturePath).then((result) => {
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  }).catch((error) => {
    process.stderr.write(`${error instanceof Error ? error.stack : String(error)}\n`);
    process.exitCode = 1;
  });
}
