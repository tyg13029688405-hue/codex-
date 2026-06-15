import { Database } from "../core/db";
import { computeQualityScore } from "../core/quality-score";
import { insertSample, refreshClusters } from "../core/scanner";
import { refreshRecommendations } from "../core/recommender";
import { listInbox } from "../core/inbox";
import { TaskSample } from "../types";

function baseSample(id: string, text: string, minute: number, thread = "thread-anchor", day = 6, hour = 2): TaskSample {
  const partial = {
    id,
    agent: "codex" as const,
    thread_id: thread,
    source_session_id: id,
    task_type: "unknown.other",
    prompt_length_bucket: text.length > 200 ? "long" as const : "short" as const,
    has_context: true,
    has_output_format: text.includes("输出") || text.includes("格式") || text.includes("Markdown"),
    turn_count: 2,
    has_revision_signal: false,
    used_tools: false,
    produced_output: true,
    wrote_files: false,
    ran_commands: false,
    completion_confidence: "high" as const,
    workspace_hash: "anchor-workspace",
    occurred_at: new Date(Date.UTC(2026, 5, day, hour, minute)).toISOString(),
    session_ref: text,
    created_at: new Date().toISOString()
  };
  return { ...partial, quality_score: computeQualityScore(partial) };
}

const paperAnchor = `你是一个论文修改助手。目标是帮我优化论文结构，并以学术严谨的态度完成修改建议。
输出格式包括：总体评价、章节调整建议、舞段分析、脚注建议、学术表达修改建议。
步骤：先检查论文结构，然后识别章节重叠，最后给出学术表达修改建议。
评价标准：必须保持论文语气，不要编造引用，注意舞段分析需要集中成独立板块。
你需要判断绪论、正文和结论之间的逻辑关系，指出章节之间是否存在重复、跳跃或论证不足。
如果某些段落语言过于口语化，需要改成学术论文语气，但不能替用户编造研究事实。
如果脚注或参考依据比较单薄，需要提示可以补充哪些方向的资料，而不是直接虚构引用。
输出时请保持条理清晰，先给总体判断，再列出章节重组方案，然后集中说明舞段分析如何展开。
示例：
输入：论文草稿和导师反馈。
输出：总体评价、章节调整建议、舞段分析、脚注建议。
请按以上要求处理后续论文段落，并保持同样格式。`;

const literatureAnchor = `你是一个文献调研助手。目标是针对用户指定领域进行全面文献调研。
输出格式包括：分类、论文标题、会议期刊、链接、简介。
步骤：先理解研究领域，然后检索论文，最后按主题分类罗列。
要求：优先 ArXiv 和顶会论文，信息必须完整准确。
你需要说明每篇文献为什么与用户指定领域相关，并尽量覆盖不同技术路线。
如果文献来自预印本、会议或期刊，需要明确标出来源情况。
输出时以分类罗列为主，不需要写成严格学术报告，但每条文献信息必须完整。
调研范围要尽量全面，既要包含经典工作，也要覆盖最新论文。
如果同一方向存在多个代表方法，需要按主题分组，避免把所有文献混在一起。
请优先提取论文标题、摘要、会议期刊、年份、链接和简短评价。
注意不要把没有来源的内容写成确定事实，无法确认的信息需要提醒用户核对。
你还需要区分基础方法、改进方法、评测数据集和应用场景，帮助用户快速建立研究脉络。
如果某篇论文只是相关但不是核心工作，需要在简介中说明它的边界和价值。
报告需要尽量覆盖代表性文献，不要只列两三篇，也不要只关注同一个作者或同一个机构。
最后可以补充一个简短总结，说明该领域目前的主要路线、常见问题和后续可以继续检索的关键词。
示例：
输入：一个研究方向。
输出：分类文献列表和每篇简介。`;

export async function runAnchorFlow(file: string): Promise<Record<string, unknown>> {
  const database = new Database(file);
  database.init();
  insertSample(database, baseSample("anchor-1", paperAnchor, 0));
  insertSample(database, baseSample("follow-strong", "按照以上要求继续处理下一段。", 10));
  insertSample(database, baseSample("follow-weak", "下一段", 20));
  insertSample(database, baseSample("new-task", "另外，换个任务，帮我写一份接口文档。", 30));

  const strong = database.get<any>("SELECT * FROM task_samples WHERE id = 'follow-strong'");
  const weak = database.get<any>("SELECT * FROM task_samples WHERE id = 'follow-weak'");
  const newTask = database.get<any>("SELECT * FROM task_samples WHERE id = 'new-task'");

  const ambiguousDb = new Database(file.replace(".sqlite", "-ambiguous.sqlite"));
  ambiguousDb.init();
  insertSample(ambiguousDb, baseSample("amb-anchor-1", paperAnchor, 0, "thread-ambiguous"));
  insertSample(ambiguousDb, baseSample("amb-anchor-2", literatureAnchor, 5, "thread-ambiguous"));
  insertSample(ambiguousDb, baseSample("amb-follow", "继续处理。", 10, "thread-ambiguous"));
  const ambiguous = ambiguousDb.get<any>("SELECT * FROM task_samples WHERE id = 'amb-follow'");

  const queueDb = new Database(file.replace(".sqlite", "-queue.sqlite"));
  queueDb.init();
  insertSample(queueDb, baseSample("queue-anchor", paperAnchor, 50, "thread-queue", 5, 23));
  insertSample(queueDb, baseSample("queue-follow-1", "按照以上要求继续处理下一段。", 10, "thread-queue", 6, 0));
  insertSample(queueDb, baseSample("queue-follow-2", "按刚才的格式继续处理下一段。", 20, "thread-queue", 6, 1));
  await refreshClusters(queueDb);
  const recommendations = refreshRecommendations(queueDb);
  const inboxItems = listInbox(queueDb, true);
  const reviewItem = inboxItems.find((item) => item.workflow_stage === "needs_confirmation");

  return {
    strong_followup: {
      is_anchor_followup: Boolean(strong?.is_anchor_followup),
      inherited_from_anchor: Boolean(strong?.inherited_from_anchor),
      inheritance_confidence: strong?.inheritance_confidence,
      anchor_resolution: strong?.anchor_resolution
    },
    weak_followup: {
      is_possible_anchor_followup: Boolean(weak?.is_possible_anchor_followup),
      inherited_from_anchor: Boolean(weak?.inherited_from_anchor),
      inheritance_confidence: weak?.inheritance_confidence,
      reason: weak?.anchor_followup_reason
    },
    new_task: {
      is_anchor_followup: Boolean(newTask?.is_anchor_followup),
      inherited_from_anchor: Boolean(newTask?.inherited_from_anchor),
      anchor_resolution: newTask?.anchor_resolution
    },
    ambiguous_followup: {
      is_possible_anchor_followup: Boolean(ambiguous?.is_possible_anchor_followup),
      inherited_from_anchor: Boolean(ambiguous?.inherited_from_anchor),
      anchor_resolution: ambiguous?.anchor_resolution
    },
    recommendation_count: recommendations.length,
    recommendation_stage: reviewItem?.workflow_stage,
    recommendation_title: reviewItem?.title
  };
}

if (require.main === module) {
  runAnchorFlow(process.argv[2]).then((result) => {
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  }).catch((error) => {
    process.stderr.write(`${error instanceof Error ? error.stack : String(error)}\n`);
    process.exitCode = 1;
  });
}
