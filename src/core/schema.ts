export const schemaSql = `
CREATE TABLE IF NOT EXISTS task_samples (
  id TEXT PRIMARY KEY,
  agent TEXT NOT NULL,
  thread_id TEXT NOT NULL,
  source_session_id TEXT,
  task_type TEXT NOT NULL,
  prompt_length_bucket TEXT,
  has_context INTEGER,
  has_output_format INTEGER,
  turn_count INTEGER,
  has_revision_signal INTEGER,
  used_tools INTEGER,
  produced_output INTEGER,
  wrote_files INTEGER,
  ran_commands INTEGER,
  completion_confidence TEXT,
  quality_score REAL,
  workspace_hash TEXT,
  task_labels_json TEXT,
  task_summary TEXT,
  input_summary TEXT,
  output_summary TEXT,
  constraints_json TEXT,
  cluster_id TEXT,
  is_workflow_anchor INTEGER,
  is_anchor_followup INTEGER,
  is_possible_anchor_followup INTEGER,
  workflow_anchor_id TEXT,
  candidate_anchor_id TEXT,
  inherited_from_anchor INTEGER,
  inheritance_confidence REAL,
  anchor_resolution TEXT,
  anchor_followup_reason TEXT,
  occurred_at TEXT,
  session_ref TEXT,
  created_at TEXT
);

CREATE TABLE IF NOT EXISTS workflow_anchors (
  anchor_id TEXT PRIMARY KEY,
  source_task_sample_id TEXT NOT NULL,
  thread_id TEXT NOT NULL,
  workspace_hash TEXT,
  task_labels_json TEXT NOT NULL,
  summaries_json TEXT NOT NULL,
  constraints_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active'
);

CREATE TABLE IF NOT EXISTS task_clusters (
  id TEXT PRIMARY KEY,
  agent TEXT NOT NULL,
  workspace_hash TEXT,
  task_type TEXT NOT NULL,
  label TEXT,
  representative_sample_id TEXT,
  common_pattern_json TEXT,
  variation_points_json TEXT,
  reusability_score REAL,
  avg_structure_similarity REAL,
  sample_count INTEGER,
  high_quality_count INTEGER,
  last_seen_at TEXT,
  ignored_until TEXT,
  created_at TEXT,
  updated_at TEXT
);

CREATE TABLE IF NOT EXISTS workflow_confirmation_queue (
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

CREATE TABLE IF NOT EXISTS recommendations (
  id TEXT PRIMARY KEY,
  cluster_id TEXT NOT NULL,
  title TEXT NOT NULL,
  status TEXT NOT NULL,
  priority TEXT NOT NULL,
  reason TEXT,
  presentation_confidence TEXT,
  confirmation_issues_json TEXT,
  sample_summary_json TEXT,
  raw_count INTEGER,
  high_quality_count INTEGER,
  window_start TEXT,
  window_end TEXT,
  created_at TEXT,
  updated_at TEXT
);

CREATE TABLE IF NOT EXISTS drafts (
  id TEXT PRIMARY KEY,
  recommendation_id TEXT NOT NULL,
  path TEXT NOT NULL,
  status TEXT NOT NULL,
  presentation_confidence TEXT,
  confirmation_issues_json TEXT,
  draft_suggestions_json TEXT,
  source TEXT,
  agent_targets TEXT,
  quality_check_json TEXT,
  created_at TEXT,
  updated_at TEXT
);

CREATE TABLE IF NOT EXISTS captured_workflows (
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

CREATE TABLE IF NOT EXISTS skill_builder_sessions (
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

CREATE TABLE IF NOT EXISTS feedback_events (
  id TEXT PRIMARY KEY,
  recommendation_id TEXT,
  cluster_id TEXT,
  type TEXT NOT NULL,
  created_at TEXT
);

CREATE TABLE IF NOT EXISTS notification_events (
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

CREATE TABLE IF NOT EXISTS scan_cursors (
  agent TEXT PRIMARY KEY,
  cursor_json TEXT,
  updated_at TEXT
);
`;
