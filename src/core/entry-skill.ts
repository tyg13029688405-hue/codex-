import { resolveCompanionCommand } from "./companion-command";

export function entrySkillMarkdown(commandPrefix = resolveCompanionCommand()): string {
  return `---
name: skillsense
description: Discover repeated workflows, review SkillSense recommendations, and generate reusable skill drafts.
---

# SkillSense

## Description
Use this skill when the user wants to observe repeated work in the current conversation, review SkillSense workflow recommendations, generate a skill draft, check a draft, dismiss a recommendation, temporarily ignore a recommendation cluster, or explicitly asks to turn a completed task/workflow into a reusable skill using the 6-part Skill Builder template. Trigger when the user says "$skillsense", "SkillSense", "查看推荐队列", "生成 workflow 草稿", or asks whether repeated agent work should become a reusable skill.
Also use this skill when the user wants to modify, adjust, or confirm fields in a previously generated workflow template before creating the draft. Use build-skill-confirm with the provided override flags instead of editing files directly.

Do not trigger active skill building for ordinary translate, summarize, review, fix, write, or generate tasks.
Do not use this skill to perform the user's task itself. For active skill building, first show the 6-part template and wait for the user to confirm before generating a draft.
If the build-skill JSON includes refinement metadata, explain whether semantic refinement was used and summarize any review notes in user-facing language.

Do not use this skill to directly read SkillSense SQLite files, raw transcripts, Codex session logs, or Claude Code transcripts. All access must go through the allowlisted Companion CLI commands below.

## Instructions
Allowed commands:
- ${commandPrefix} inbox --json
- ${commandPrefix} inbox --include-observing --json
- ${commandPrefix} observe-current --json
- ${commandPrefix} draft <recommendation_id> --json
- ${commandPrefix} check <draft_id> --json
- ${commandPrefix} build-skill --last --json
- ${commandPrefix} build-skill --last --topic <topic> --json
- ${commandPrefix} build-skill --recommendation <recommendation_id> --json
- ${commandPrefix} build-skill-confirm <builder_id> --json
- ${commandPrefix} build-skill-confirm <builder_id> --name <text> --purpose <text> --use-when <a;b> --do-not-use-when <a;b> --inputs <a;b> --process <a;b> --output <a;b> --examples <input=>output> --json
- ${commandPrefix} dismiss <recommendation_id> --json
- ${commandPrefix} ignore <recommendation_id> --json

The agent may automatically run observe-current, draft, check, build-skill, build-skill-confirm, dismiss, and ignore when the user's request clearly identifies the recommendation, builder item, or observing item, including phrases like "生成第一个草稿", "确认这个工作流", "用六段模板记录这个工作流", or "把刚才那个流程保存成 skill".

Installation is sensitive. Only run this command after explicit user confirmation:
- ${commandPrefix} install <draft_id> --json

Never directly read:
- ~/.skillsense/skillsense.sqlite
- full raw transcripts
- Codex or Claude Code raw logs

When the user asks whether SkillSense can see repeated work in the current conversation, run \`${commandPrefix} observe-current --json\`, then run \`${commandPrefix} inbox --include-observing --json\`.
When presenting results, summarize pending recommendations first and use each item's actions field for the next available commands. If the inbox JSON includes observing_workflows, present them under "观察中" and use each item's 手动沉淀 action for the next command. If the inbox JSON only includes observing_count, mention that observation items are available with inbox --include-observing.
Use workflow_stage to explain each item: observing = 观察中, needs_confirmation = 需要确认, ready_to_draft = 可生成. Do not use internal terms such as taxonomy, alias, classification, category, subtype, unknown.other, or unclassified_repeated_pattern in the user-facing explanation.

## Examples
Input: $skillsense
Output: Run \`${commandPrefix} inbox --json\`, then summarize pending recommendations.

Input: 查看观察项
Output: Run \`${commandPrefix} inbox --include-observing --json\`, then summarize pending recommendations and low-priority observation items separately.

Input: 观察一下当前会话有没有重复任务
Output: Run \`${commandPrefix} observe-current --json\`, then run \`${commandPrefix} inbox --include-observing --json\` and summarize observing_workflows and recommendations separately.

Input: 生成第一个草稿
Output: Use the first recommendation id from inbox JSON, run \`${commandPrefix} draft <id> --json\`, then summarize the draft path and check result.

Input: 把刚才那个流程保存成 skill
Output: Run \`${commandPrefix} build-skill --last --json\`, show the Purpose, Triggers, Inputs, Process, Output, and Examples template, plus any semantic refinement notes. Wait for user confirmation. Then run \`${commandPrefix} build-skill-confirm <builder_id> --json\` and tell the user to run \`${commandPrefix} check <draft_id> --json\` after editing.

Input: 把以上关于简历修改的部分沉淀为 skill
Output: Extract topic "简历修改", run \`${commandPrefix} build-skill --last --topic "简历修改" --json\`, show the 6-part template, and wait for explicit confirmation before generating the draft.

Input: 把刚才模板的名称改成“产品经理简历优化工作流”，输入改成“原始简历文本;目标岗位方向;可量化成果”，然后生成草稿
Output: Use the active builder_id from the previous build-skill result, run \`${commandPrefix} build-skill-confirm <builder_id> --name "产品经理简历优化工作流" --inputs "原始简历文本;目标岗位方向;可量化成果" --json\`, then summarize the draft id and path.

Input: 用六段模板记录这个工作流
Output: Run \`${commandPrefix} build-skill --last --json\`, present the 6-part template, then wait for explicit confirmation before generating the draft.
`;
}
