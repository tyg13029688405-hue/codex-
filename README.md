# SkillSense

SkillSense is a local-first workflow observer for Codex and Claude Code. It watches repeated AI coding workflows, turns stable patterns into editable six-part templates, and helps users generate reusable `SKILL.md` drafts without storing full transcripts.

The current MVP is a Companion CLI plus a generated Agent Entry Skill.

## What It Does

SkillSense helps answer a simple question:

```text
Which tasks do I keep asking my coding agent to do, and should any of them become reusable skills?
```

It can:

- observe the current Codex conversation for repeated workflows
- scan local Codex session files
- extract structured task samples from prompts and assistant summaries
- cluster similar workflow patterns
- show workflow states as `observing`, `needs_confirmation`, or `ready_to_draft`
- generate editable six-part skill templates
- create, check, and install `SKILL.md` drafts
- install an Agent Entry Skill for Codex and Claude Code

## Current Main Flow

```text
observe-current
-> inbox: observing / needs_confirmation / ready_to_draft
-> build-skill --recommendation or build-skill --last --topic
-> build-skill-confirm
-> check / install
```

Older commands such as `capture-last`, `capture-confirm`, and `confirm-workflow` are compatibility shims and now return deprecation messages.

## Status

This is an MVP and developer preview. It is useful for local experimentation, but it is not yet packaged as a polished end-user app.

Implemented:

- Companion CLI
- Codex session adapter
- Agent Entry Skill generation
- local SQLite state
- rule-based task extraction
- workflow clustering and recommendation
- current-conversation observation
- topic-aware active skill building
- draft quality checks
- macOS notification support
- acceptance and evaluation fixtures

Not yet implemented:

- npm package release
- full Claude Code transcript adapter
- background daemon or scheduled scanning
- native UI
- model-backed scan-time classification
- team/shared workflow discovery

See [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md) for implementation details, known gaps, and current architecture notes.

## Installation

```bash
npm install
npm run build
node dist/cli.js init
```

`init` creates local SkillSense state and installs the Agent Entry Skill where possible:

```text
~/.skillsense/
~/.codex/skills/skillsense/SKILL.md
~/.claude/skills/skillsense/SKILL.md
```

If your default npm cache has permission issues, use a local cache:

```bash
npm install --cache .npm-cache
```

## Usage

Observe the current Codex conversation:

```bash
node dist/cli.js observe-current --json
node dist/cli.js inbox --include-observing --json
```

Build a skill from a topic in recent context:

```bash
node dist/cli.js build-skill --last --topic "code review" --json
```

Build a skill from an inbox recommendation:

```bash
node dist/cli.js build-skill --recommendation <recommendation_id> --json
```

Confirm a generated six-part template:

```bash
node dist/cli.js build-skill-confirm <builder_id> --json
```

Confirm with field overrides:

```bash
node dist/cli.js build-skill-confirm <builder_id> \
  --name "Code Review Workflow" \
  --purpose "Review code changes for correctness, risks, and actionable fixes." \
  --inputs "code diff;related files;review focus" \
  --output "overall judgment;findings by severity;fix suggestions" \
  --json
```

Check and install a draft:

```bash
node dist/cli.js check <draft_id> --json
node dist/cli.js install <draft_id> --agent codex --json
```

## CLI Commands

```bash
node dist/cli.js init
node dist/cli.js doctor
node dist/cli.js scan --mock
node dist/cli.js scan --since-last
node dist/cli.js observe-current --json
node dist/cli.js inbox --include-observing --json
node dist/cli.js build-skill --last --json
node dist/cli.js build-skill --last --topic "<topic>" --json
node dist/cli.js build-skill --recommendation <recommendation_id> --json
node dist/cli.js build-skill-confirm <builder_id> --json
node dist/cli.js check <draft_id> --json
node dist/cli.js install <draft_id> --agent codex
node dist/cli.js dismiss <recommendation_id> --json
node dist/cli.js ignore <recommendation_id> --json
node dist/cli.js notify --test
node dist/cli.js clear
```

## Local State And Privacy

Runtime state is stored locally:

```text
~/.skillsense/
  config.json
  skillsense.sqlite
  drafts/
  export/
  logs/
```

For isolated testing, override the state directory:

```bash
SKILLSENSE_HOME=/tmp/skillsense-test node dist/cli.js scan --mock
```

SkillSense is designed to avoid storing full raw transcripts in normal workflow state. It stores structured task samples, session references, labels, summaries, recommendations, and draft metadata.

## Notifications

SkillSense can send macOS notifications after `scan` creates a high-priority recommendation. It uses `terminal-notifier` when available and falls back to a macOS script path.

```bash
brew install terminal-notifier
node dist/cli.js notify --test
```

Disable automatic notifications during tests:

```bash
SKILLSENSE_NOTIFICATIONS=0 node dist/cli.js scan --mock
```

## Development

Build:

```bash
npm run build
```

Run the acceptance suite:

```bash
npm run acceptance
```

The default acceptance fixtures live under:

```text
fixtures/eval/
fixtures/codex/
```

To use a different evaluation fixture directory:

```bash
SKILLSENSE_EVAL_DIR=/path/to/eval-fixtures npm run acceptance
```

## Repository Contents

Include these in source control:

```text
README.md
LICENSE
docs/
config/
fixtures/
src/
package.json
package-lock.json
tsconfig.json
.gitignore
```

Do not commit generated or local runtime files:

```text
node_modules/
dist/
.npm-cache/
.skillsense*/
*.sqlite
evaluation-report.json
```

## License

MIT
