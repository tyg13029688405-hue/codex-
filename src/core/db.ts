import { execFileSync } from "node:child_process";
import { ensureDir } from "./fs";
import { paths } from "./paths";
import { schemaSql } from "./schema";

const SQLITE_MAX_BUFFER = 64 * 1024 * 1024;

export function sqlQuote(value: unknown): string {
  if (value === null || value === undefined) return "NULL";
  if (typeof value === "number") return Number.isFinite(value) ? String(value) : "NULL";
  if (typeof value === "boolean") return value ? "1" : "0";
  return `'${String(value).replaceAll("'", "''")}'`;
}

export class Database {
  constructor(public readonly file = paths.db) {}

  init(): void {
    ensureDir(paths.root);
    this.exec(schemaSql);
    this.migrate();
  }

  exec(sql: string): void {
    execFileSync("sqlite3", ["-cmd", ".timeout 5000", this.file], { input: sql, stdio: ["pipe", "pipe", "pipe"] });
  }

  query<T>(sql: string): T[] {
    const output = execFileSync("sqlite3", ["-cmd", ".timeout 5000", "-json", this.file, sql], { encoding: "utf8", maxBuffer: SQLITE_MAX_BUFFER }).trim();
    if (!output) return [];
    return JSON.parse(output) as T[];
  }

  get<T>(sql: string): T | null {
    return this.query<T>(sql)[0] ?? null;
  }

  private migrate(): void {
    const taskSampleColumns = this.query<{ name: string }>("PRAGMA table_info(task_samples);").map((row) => row.name);
    const taskClusterColumns = this.query<{ name: string }>("PRAGMA table_info(task_clusters);").map((row) => row.name);
    const recommendationColumns = this.query<{ name: string }>("PRAGMA table_info(recommendations);").map((row) => row.name);
    const draftColumns = this.query<{ name: string }>("PRAGMA table_info(drafts);").map((row) => row.name);
    const tables = this.query<{ name: string }>("SELECT name FROM sqlite_master WHERE type='table';").map((row) => row.name);
    const addSample = (name: string, type: string) => {
      if (!taskSampleColumns.includes(name)) this.exec(`ALTER TABLE task_samples ADD COLUMN ${name} ${type};`);
    };
    const addCluster = (name: string, type: string) => {
      if (!taskClusterColumns.includes(name)) this.exec(`ALTER TABLE task_clusters ADD COLUMN ${name} ${type};`);
    };
    const addRecommendation = (name: string, type: string) => {
      if (!recommendationColumns.includes(name)) this.exec(`ALTER TABLE recommendations ADD COLUMN ${name} ${type};`);
    };
    const addDraft = (name: string, type: string) => {
      if (!draftColumns.includes(name)) this.exec(`ALTER TABLE drafts ADD COLUMN ${name} ${type};`);
    };
    addSample("wrote_files", "INTEGER");
    addSample("ran_commands", "INTEGER");
    addSample("task_labels_json", "TEXT");
    addSample("task_summary", "TEXT");
    addSample("input_summary", "TEXT");
    addSample("output_summary", "TEXT");
    addSample("constraints_json", "TEXT");
    addSample("cluster_id", "TEXT");
    addSample("is_workflow_anchor", "INTEGER");
    addSample("is_anchor_followup", "INTEGER");
    addSample("is_possible_anchor_followup", "INTEGER");
    addSample("workflow_anchor_id", "TEXT");
    addSample("candidate_anchor_id", "TEXT");
    addSample("inherited_from_anchor", "INTEGER");
    addSample("inheritance_confidence", "REAL");
    addSample("anchor_resolution", "TEXT");
    addSample("anchor_followup_reason", "TEXT");
    addCluster("label", "TEXT");
    addCluster("representative_sample_id", "TEXT");
    addCluster("common_pattern_json", "TEXT");
    addCluster("variation_points_json", "TEXT");
    addCluster("reusability_score", "REAL");
    addCluster("avg_structure_similarity", "REAL");
    addRecommendation("presentation_confidence", "TEXT");
    addRecommendation("confirmation_issues_json", "TEXT");
    addRecommendation("sample_summary_json", "TEXT");
    addDraft("presentation_confidence", "TEXT");
    addDraft("confirmation_issues_json", "TEXT");
    addDraft("draft_suggestions_json", "TEXT");
    addDraft("source", "TEXT");
    if (!tables.includes("workflow_confirmation_queue")) {
      this.exec(`
        CREATE TABLE workflow_confirmation_queue (
          id TEXT PRIMARY KEY,
          cluster_id TEXT NOT NULL,
          state TEXT NOT NULL,
          raw_count_7d INTEGER,
          active_days_7d INTEGER,
          keywords_json TEXT,
          stable_signals_json TEXT,
          suggested_workflow_purpose TEXT,
          suggested_trigger_scenario TEXT,
          suggested_input_requirements_json TEXT,
          suggested_output_format TEXT,
          suggested_non_goals TEXT,
          confirmation_status TEXT NOT NULL,
          user_confirmed_workflow_json TEXT,
          created_at TEXT,
          updated_at TEXT
        );
      `);
    }
    if (!tables.includes("notification_events")) {
      this.exec(`
        CREATE TABLE notification_events (
          id TEXT PRIMARY KEY,
          recommendation_id TEXT,
          cluster_id TEXT,
          type TEXT NOT NULL,
          title TEXT NOT NULL,
          body TEXT NOT NULL,
          status TEXT NOT NULL,
          error TEXT,
          created_at TEXT NOT NULL
        );
      `);
    }
    if (!tables.includes("captured_workflows")) {
      this.exec(`
        CREATE TABLE captured_workflows (
          id TEXT PRIMARY KEY,
          source_session_ref TEXT,
          source_task_sample_id TEXT,
          status TEXT NOT NULL,
          summary_json TEXT,
          user_confirmation_json TEXT,
          draft_id TEXT,
          created_at TEXT,
          updated_at TEXT
        );
      `);
    }
    if (!tables.includes("skill_builder_sessions")) {
      this.exec(`
        CREATE TABLE skill_builder_sessions (
          id TEXT PRIMARY KEY,
          source TEXT NOT NULL,
          source_session_ref TEXT,
          template_json TEXT NOT NULL,
          missing_fields_json TEXT NOT NULL,
          refinement_json TEXT,
          status TEXT NOT NULL,
          draft_id TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
      `);
    }
    const builderColumns = tables.includes("skill_builder_sessions")
      ? this.query<{ name: string }>("PRAGMA table_info(skill_builder_sessions)").map((column) => column.name)
      : [];
    if (tables.includes("skill_builder_sessions") && !builderColumns.includes("refinement_json")) {
      this.exec("ALTER TABLE skill_builder_sessions ADD COLUMN refinement_json TEXT;");
    }
    this.exec("CREATE INDEX IF NOT EXISTS idx_recommendations_confidence ON recommendations(presentation_confidence);");
  }
}

export function db(): Database {
  return new Database();
}
