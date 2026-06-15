export type AgentType = "codex" | "claude";
export type Confidence = "high" | "medium" | "low";
export type RecommendationStatus = "pending" | "observing" | "drafted" | "dismissed" | "installed";
export type RecommendationPriority = "high" | "low";

export interface TaxonomyLabel {
  category: string;
  subtype: string;
}

export interface TaskLabels {
  task_type: TaxonomyLabel;
  input_dependencies: TaxonomyLabel[];
  output_goal: TaxonomyLabel;
  output_formats: TaxonomyLabel[];
  tool_behaviors: TaxonomyLabel[];
  fixed_contexts: TaxonomyLabel[];
}

export interface TaskSample {
  id: string;
  agent: AgentType;
  thread_id: string;
  source_session_id: string;
  task_type: string;
  prompt_length_bucket: "short" | "medium" | "long";
  has_context: boolean;
  has_output_format: boolean;
  turn_count: number;
  has_revision_signal: boolean;
  used_tools: boolean;
  produced_output: boolean;
  wrote_files?: boolean;
  ran_commands?: boolean;
  completion_confidence: Confidence;
  quality_score: number;
  workspace_hash: string;
  task_labels?: TaskLabels;
  task_summary?: string;
  input_summary?: string;
  output_summary?: string;
  constraints?: string[];
  raw_prompt?: string;
  raw_assistant_summary?: string;
  cluster_id?: string | null;
  is_workflow_anchor?: boolean;
  is_anchor_followup?: boolean;
  is_possible_anchor_followup?: boolean;
  workflow_anchor_id?: string | null;
  candidate_anchor_id?: string | null;
  inherited_from_anchor?: boolean;
  inheritance_confidence?: number | null;
  anchor_resolution?: "resolved" | "ambiguous" | "none";
  anchor_followup_reason?: string | null;
  occurred_at: string;
  session_ref: string;
  created_at: string;
}

export interface TaskCluster {
  id: string;
  agent: AgentType;
  workspace_hash: string;
  task_type: string;
  label: string;
  representative_sample_id: string | null;
  common_pattern_json: string | null;
  variation_points_json: string | null;
  reusability_score: number;
  avg_structure_similarity: number;
  sample_count: number;
  high_quality_count: number;
  last_seen_at: string;
  ignored_until: string | null;
  created_at: string;
  updated_at: string;
}

export interface Recommendation {
  id: string;
  cluster_id: string;
  title: string;
  status: RecommendationStatus;
  priority: RecommendationPriority;
  reason: string;
  presentation_confidence?: "high" | "low" | null;
  confirmation_issues_json?: string | null;
  sample_summary_json?: string | null;
  raw_count: number;
  high_quality_count: number;
  window_start: string;
  window_end: string;
  created_at: string;
  updated_at: string;
}

export interface QualityCheckResult {
  passed: boolean;
  required: Array<{ key: string; passed: boolean; message: string }>;
  suggestions: string[];
}
