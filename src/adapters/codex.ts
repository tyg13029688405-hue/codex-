import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { expandHome } from "../core/config";
import { extractRawPrompt } from "../core/raw-extractor";
import { computeQualityScore } from "../core/quality-score";
import { isWorkflowAnchorPrompt } from "../core/workflow-anchor";
import { TaskSample } from "../types";

interface CodexEvent {
  timestamp?: string;
  type?: string;
  payload?: any;
}

interface CodexTurn {
  id: string;
  thread_id: string;
  source_session_id: string;
  raw_user_prompt: string;
  assistant_summary: string;
  tool_events: string[];
  workspace_hash: string;
  occurred_at: string;
  session_ref: string;
}

export interface CodexProbeReport {
  configured_paths: Array<{ path: string; expanded_path: string; exists: boolean; kind: "file" | "directory" | "missing" | "other" }>;
  rollout_files_found: number;
  parseable_files: number;
  unreadable_or_unsupported_files: number;
  task_samples_found: number;
  workflow_anchors_found: number;
  anchor_followups_found: number;
  used_tool_samples: number;
  ran_command_samples: number;
  newest_session_mtime_ms?: number;
  warnings: string[];
}

function hash(value: string): string {
  return crypto.createHash("sha256").update(value || "unknown").digest("hex").slice(0, 16);
}

function textFromContent(content: unknown): string {
  if (!Array.isArray(content)) return "";
  return content
    .map((item: any) => typeof item?.text === "string" ? item.text : "")
    .filter(Boolean)
    .join("\n");
}

function toolName(payload: any): string | null {
  const type = payload?.type;
  const name = payload?.name;
  if (typeof name === "string") return name;
  if (typeof type === "string" && type.includes("function_call")) {
    const execution = payload.execution;
    if (typeof execution === "string") return execution;
    return "function_call";
  }
  if (typeof type === "string" && type.includes("tool")) return type;
  return null;
}

function bucket(text: string): TaskSample["prompt_length_bucket"] {
  if (text.length < 200) return "short";
  if (text.length < 1200) return "medium";
  return "long";
}

function hasRetry(text: string): boolean {
  return /不对|重新|再来|改成|不是这个|错了|重写|再试一次|try again|regenerate/i.test(text);
}

function hasOutputFormat(text: string): boolean {
  return /输出格式|格式|Markdown|JSON|表格|列表|结构如下|return as|output format/i.test(text);
}

function hasAnchorFollowupPhrase(text: string): boolean {
  return /按照以上要求|按以上要求|按照上面的要求|按刚才|按刚才的格式|按前面的要求|继续|继续处理|继续分析|继续写|同样格式|保持同样格式|基于上面|基于以上内容|照这个格式|照上面的格式|same format|continue|as above|follow the previous requirements|based on the above|use the same format|keep the same structure/i.test(text);
}

function toTaskSample(turn: CodexTurn): TaskSample {
  const extracted = extractRawPrompt({
    raw_user_prompt_zh: turn.raw_user_prompt,
    raw_assistant_summary: turn.assistant_summary,
    raw_tool_events: turn.tool_events.join(" ")
  });
  const partial = {
    id: turn.id,
    agent: "codex" as const,
    thread_id: turn.thread_id,
    source_session_id: turn.source_session_id,
    task_type: `${extracted.task_type.category}.${extracted.task_type.subtype}`,
    prompt_length_bucket: bucket(turn.raw_user_prompt),
    has_context: turn.raw_user_prompt.length >= 200,
    has_output_format: hasOutputFormat(turn.raw_user_prompt) || extracted.output_formats.length > 0,
    turn_count: 1,
    has_revision_signal: hasRetry(turn.raw_user_prompt),
    used_tools: turn.tool_events.length > 0,
    produced_output: turn.assistant_summary.trim().length > 0,
    wrote_files: turn.tool_events.some((event) => /write|edit|create/i.test(event)),
    ran_commands: turn.tool_events.some((event) => /exec|command|run|shell/i.test(event)),
    completion_confidence: "high" as const,
    workspace_hash: turn.workspace_hash,
    task_labels: extracted.task_labels,
    constraints: extracted.constraints,
    task_summary: extracted.task_summary,
    input_summary: extracted.input_summary,
    output_summary: extracted.output_summary,
    occurred_at: turn.occurred_at,
    session_ref: turn.session_ref,
    raw_prompt: turn.raw_user_prompt,
    raw_assistant_summary: turn.assistant_summary,
    created_at: new Date().toISOString()
  };
  return { ...partial, quality_score: computeQualityScore(partial) };
}

export function parseCodexRollout(file: string): TaskSample[] {
  const lines = fs.readFileSync(file, "utf8").split(/\n/).filter(Boolean);
  const events = lines.map((line) => JSON.parse(line) as CodexEvent);
  const meta = events.find((event) => event.type === "session_meta")?.payload ?? {};
  const threadId = meta.id || path.basename(file).replace(/^rollout-/, "").replace(/\.jsonl$/, "");
  const workspaceHash = hash(meta.cwd || "");
  const turns: CodexTurn[] = [];
  let current: CodexTurn | null = null;
  let turnIndex = 0;

  function finish(): void {
    if (!current) return;
    if (current.raw_user_prompt.trim()) turns.push(current);
    current = null;
  }

  for (const event of events) {
    const payload = event.payload ?? {};
    if (event.type !== "response_item") continue;
    if (payload.type === "message" && payload.role === "user") {
      finish();
      turnIndex += 1;
      current = {
        id: `${threadId}:${turnIndex}`,
        thread_id: threadId,
        source_session_id: threadId,
        raw_user_prompt: textFromContent(payload.content),
        assistant_summary: "",
        tool_events: [],
        workspace_hash: workspaceHash,
        occurred_at: event.timestamp || meta.timestamp || new Date().toISOString(),
        session_ref: `codex://${threadId}/${turnIndex}`
      };
      continue;
    }
    if (!current) continue;
    if (payload.type === "message" && payload.role === "assistant") {
      const text = textFromContent(payload.content);
      if (text) current.assistant_summary = [current.assistant_summary, text].filter(Boolean).join("\n").slice(-4000);
      continue;
    }
    const name = toolName(payload);
    if (name) current.tool_events.push(name);
  }
  finish();
  return turns.map(toTaskSample);
}

export function findCodexRolloutFiles(paths: string[]): string[] {
  const files: string[] = [];
  for (const configured of paths) {
    const expanded = expandHome(configured);
    if (!fs.existsSync(expanded)) continue;
    const stat = fs.statSync(expanded);
    if (stat.isFile() && expanded.endsWith(".jsonl")) {
      files.push(expanded);
      continue;
    }
    if (!stat.isDirectory()) continue;
    const stack = [expanded];
    while (stack.length > 0) {
      const dir = stack.pop()!;
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) stack.push(full);
        else if (entry.isFile() && entry.name.startsWith("rollout-") && entry.name.endsWith(".jsonl")) files.push(full);
      }
    }
  }
  return [...new Set(files)].sort();
}

export function codexSamplesFromPaths(paths: string[], sinceMtimeMs?: number): TaskSample[] {
  const samples: TaskSample[] = [];
  for (const file of findCodexRolloutFiles(paths)) {
    try {
      if (sinceMtimeMs !== undefined && fs.statSync(file).mtimeMs <= sinceMtimeMs) continue;
      samples.push(...parseCodexRollout(file));
    } catch {
      // Ignore unreadable or future-format rollout files in the MVP adapter.
    }
  }
  return samples;
}

export function probeCodexSessions(paths: string[]): CodexProbeReport {
  const configuredPaths = paths.map((configuredPath) => {
    const expandedPath = expandHome(configuredPath);
    if (!fs.existsSync(expandedPath)) {
      return { path: configuredPath, expanded_path: expandedPath, exists: false, kind: "missing" as const };
    }
    const stat = fs.statSync(expandedPath);
    return {
      path: configuredPath,
      expanded_path: expandedPath,
      exists: true,
      kind: stat.isFile() ? "file" as const : stat.isDirectory() ? "directory" as const : "other" as const
    };
  });
  const files = findCodexRolloutFiles(paths);
  let parseableFiles = 0;
  let unsupportedFiles = 0;
  let taskSamples = 0;
  let workflowAnchors = 0;
  let anchorFollowups = 0;
  let usedToolSamples = 0;
  let ranCommandSamples = 0;
  let newestMtime: number | undefined;
  const warnings: string[] = [];

  for (const file of files) {
    try {
      const stat = fs.statSync(file);
      newestMtime = newestMtime === undefined ? stat.mtimeMs : Math.max(newestMtime, stat.mtimeMs);
      const samples = parseCodexRollout(file);
      parseableFiles += 1;
      taskSamples += samples.length;
      workflowAnchors += samples.filter(isWorkflowAnchorPrompt).length;
      anchorFollowups += samples.filter((sample) => !isWorkflowAnchorPrompt(sample) && hasAnchorFollowupPhrase(sample.raw_prompt ?? "")).length;
      usedToolSamples += samples.filter((sample) => sample.used_tools).length;
      ranCommandSamples += samples.filter((sample) => sample.ran_commands).length;
    } catch (error) {
      unsupportedFiles += 1;
      warnings.push(`无法解析 Codex session 文件：${path.basename(file)} (${(error as Error).message})`);
    }
  }

  return {
    configured_paths: configuredPaths,
    rollout_files_found: files.length,
    parseable_files: parseableFiles,
    unreadable_or_unsupported_files: unsupportedFiles,
    task_samples_found: taskSamples,
    workflow_anchors_found: workflowAnchors,
    anchor_followups_found: anchorFollowups,
    used_tool_samples: usedToolSamples,
    ran_command_samples: ranCommandSamples,
    newest_session_mtime_ms: newestMtime,
    warnings
  };
}
