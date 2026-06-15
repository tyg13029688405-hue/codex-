# SkillSense Development Notes

This document describes the current MVP implementation state for SkillSense. It is intended for maintainers and early contributors who want to understand what has been built, what is intentionally out of scope, and what still needs work before a broader release.

## Product Shape

SkillSense is currently implemented as:

- Companion CLI: local workflow observation, scanning, clustering, recommendation, draft generation, checking, install, and feedback commands.
- Agent Entry Skill: a generated `SKILL.md` entry point for Codex and Claude Code that tells an agent which CLI commands it may run.
- Local-first storage: SQLite state under `~/.skillsense` by default, or `SKILLSENSE_HOME` for isolated runs.

The current product direction has been narrowed to one main flow:

```text
observe-current
-> inbox: observing / needs_confirmation / ready_to_draft
-> build-skill --recommendation or build-skill --last --topic
-> build-skill-confirm with optional field overrides
-> check / install
```

Older entry points are kept only for compatibility and now return deprecation messages.

## Implemented

### CLI Foundation

Implemented commands:

- `init`: creates local state directories, initializes SQLite, copies default config files, and installs the Agent Entry Skill.
- `doctor`: reports local setup health, including agent paths and Codex scan readiness.
- `scan`: scans configured sessions and updates task samples, clusters, recommendations, and notification state.
- `observe-current`: reads the latest Codex session, filters SkillSense self-noise, writes current-session observations, refreshes clusters, and updates observing or recommendation state.
- `inbox`: shows recommendations and, with `--include-observing`, low-sample observation items.
- `build-skill`: creates a six-part editable skill template from the latest task, a topic, or a recommendation.
- `build-skill-confirm`: applies optional field overrides and generates a `SKILL.md` draft.
- `check`: validates a draft and moves it toward `ready` if it passes quality checks.
- `install`: installs ready drafts into Codex and/or Claude skill directories.
- `dismiss` / `ignore`: handles feedback for recommendations.
- `clear`: clears old local data or drafts.
- `notify`: tests macOS notification delivery.
- `metrics`: reports workflow funnel metrics.
- `entry` / `codex-ready`: generates and verifies the Agent Entry Skill.

Deprecated compatibility commands:

- `capture-last`
- `capture-confirm`
- `confirm-workflow`

These commands no longer create new drafts. They point users to the `build-skill` flow.

### Session Parsing

Implemented Codex session support:

- Reads Codex rollout JSONL files.
- Extracts user tasks and assistant summaries.
- Tracks tool behavior such as file reads, edits, command execution, and web/search-like activity when present.
- Stores session references instead of full raw transcripts.
- Detects workflow anchors and anchor followups for long prompt followed by short "continue / same format / 按以上要求" style reuse.

Claude Code support is currently limited to generated entry skill installation and configurable paths. Full Claude transcript parsing is not complete.

### Raw Prompt Extraction

Implemented a rule-based raw prompt extractor:

- Maps raw user prompts, assistant summaries, and tool events into structured `task_sample` fields.
- Supports configurable taxonomy, aliases, output-goal maps, and constraint lexicon.
- Normalizes known label quirks such as `unknown`, `unknown.unknown`, `other`, and `other.other` into `unknown.other`.
- Computes `quality_score` using local rules.

No model call is required for the default extraction path.

### Workflow Similarity And Recommendation

Implemented:

- Task sample clustering using structured task labels.
- Structure similarity and semantic summary-based fallback.
- Reusability scoring.
- Recommendation thresholds for repeated workflows.
- Low-confidence repeated workflows are routed through recommendations with `workflow_stage = needs_confirmation`.
- Observation state for sample-insufficient workflows with `workflow_stage = observing`.

The inbox now exposes one primary user-facing stage field:

```text
observing
needs_confirmation
ready_to_draft
```

This is the field agents and UIs should use instead of inspecting internal confidence details.

### Current Conversation Observation

Implemented `observe-current`:

- Reads the most recently modified Codex session when a current thread ID is not available.
- Takes recent turns, filters SkillSense commands, and records real tasks.
- Shows workflows with two similar tasks as observing.
- Keeps workflows visible when three or more samples exist but stability is insufficient.
- Calls recommendation refresh after observation so mature clusters can move into the normal recommendation path.

### Topic-Aware Active Skill Building

Implemented:

- `build-skill --last --topic "<topic>" --json`
- Topic extraction from user phrases such as "把以上关于 X 的部分沉淀为 skill".
- Topic-based context retrieval using keyword and short phrase matching.
- Topic-aware fallback templates when matching context is weak.
- Guardrail to avoid falling back to the latest unrelated task when a topic is provided but no matching context is found.

This is generic topic support. There are no core special cases for resume editing, essay scoring, or other single domains.

### Six-Part Skill Builder

Implemented six-part templates:

```text
Purpose
Triggers
Inputs
Process
Output
Examples
```

`build-skill-confirm` supports optional overrides:

- `--name`
- `--purpose`
- `--use-when`
- `--do-not-use-when`
- `--inputs`
- `--process`
- `--output`
- `--examples`

List fields support both English and Chinese semicolons.

Examples are optional and do not block draft creation. Missing examples can still keep a draft in `needs_review` depending on quality checks.

### Draft Quality And Install

Implemented:

- `SKILL.md` quality checks for required sections, readable title, output format, sensitive content, internal labels, and weak fallback text.
- Draft status flow: `created` / `needs_review` / `ready` / `installed`.
- Install is blocked unless the draft is `ready` and passes quality checks.
- Install errors return JSON in JSON mode instead of stack traces.

### Notifications

Implemented macOS notification support:

- Uses `terminal-notifier` when available.
- Falls back to a macOS script path.
- Notifications are skipped for vague fallback titles such as "重复任务工作流".
- Notification failures do not block scan or recommendation flow.

### Evaluation And Acceptance

Implemented acceptance and evaluation scripts:

- Raw prompt extraction metrics.
- Pairwise same-workflow evaluation.
- Recommendation precision/recall evaluation.
- Anchor and followup behavior checks.
- Codex adapter checks.
- Active build-skill flow checks.
- Observation and inbox stage checks.
- Deprecated command checks.

Current command:

```bash
npm run acceptance
```

The latest local run passes.

## Not Implemented

### Production Packaging

Not done yet:

- npm package publishing.
- versioned release workflow.
- binaries or packaged installers.
- signed macOS helper app for notifications.

The repo currently expects local TypeScript build and `node dist/cli.js`.

### Full Multi-Agent Support

Not done yet:

- Full Claude Code transcript adapter.
- Cursor, Windsurf, ChatGPT Desktop, or other agent adapters.
- A stable cross-agent current-thread identity.

### Model-Backed Classification

Not done yet:

- Cloud model classification in scan.
- Model review for medium-similarity pairs.
- Model-generated rich examples.
- Model-generated taxonomy or alias updates.

The current default path is local rules plus optional skill builder refinement hooks.

### First-Class UI

Not done yet:

- Native Codex panel.
- Browser UI.
- Editable confirmation form outside CLI/agent interaction.
- Clickable notification-to-confirmation flow.

Current UX is CLI plus Agent Entry Skill.

### Automatic Scheduling

Not done yet:

- background daemon.
- launchd integration.
- SessionEnd hook integration.
- daily scan scheduler.
- CPU/battery/do-not-disturb controls.

Manual `scan`, `observe-current`, and agent-triggered flows are the supported MVP.

### Team Features

Not done yet:

- shared workflow discovery.
- team skill recommendations.
- shared taxonomy and alias governance.
- cloud sync.

## Known Issues And Risks

### SQLite Wrapper Scalability

The database wrapper shells out to `sqlite3`. In earlier real-session tests, large full scans could hit buffer limits when pulling too much JSON at once. The acceptance suite passes, but production-scale scans should move to pagination or a native SQLite library.

### Current Session Detection

`observe-current` falls back to the most recently modified Codex rollout file. This works for MVP, but it can pick the wrong session if several Codex windows or threads are active.

### Topic Retrieval Is Lexical

Topic retrieval is rule-based and keyword-driven. It intentionally avoids hidden model calls, but it can miss semantically related context when the same topic is described using different words.

### Template Quality Still Needs Human Review

Low-confidence templates are intentionally editable. SkillSense can produce useful half-finished templates, but it should not be trusted to install vague drafts without user review.

### Notification Identity

`terminal-notifier` improves macOS notification behavior, but a fully productized app identity would require a dedicated notifier helper app.

### Old Tables Remain

The following legacy tables/paths may remain in local databases for compatibility:

- `captured_workflows`
- `workflow_confirmation_queue`

They are not part of the active MVP path and should not receive new product investment unless the architecture changes again.

### Entry Skill Must Be Refreshed After Changes

After changing the generated entry skill text, users must run:

```bash
node dist/cli.js init
```

Then restart Codex or Claude Code so the agent reloads the updated `SKILL.md`.

## Files To Publish

Recommended source files:

- `README.md`
- `package.json`
- `package-lock.json`
- `tsconfig.json`
- `.gitignore`
- `src/`
- `config/`
- `fixtures/`
- `docs/`

Recommended to exclude:

- `node_modules/`
- `dist/`
- `.npm-cache/`
- `.skillsense*/`
- `*.sqlite`
- `*.sqlite-shm`
- `*.sqlite-wal`
- `evaluation-report.json`
- local logs and OS metadata

## Useful Local Commands

```bash
npm install
npm run build
npm run acceptance
node dist/cli.js init
node dist/cli.js observe-current --json
node dist/cli.js inbox --include-observing --json
node dist/cli.js build-skill --last --topic "example topic" --json
node dist/cli.js build-skill-confirm <builder_id> --json
node dist/cli.js check <draft_id> --json
node dist/cli.js install <draft_id> --agent codex --json
```
