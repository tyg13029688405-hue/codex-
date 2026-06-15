import { TaskSample } from "../types";
import { loadConfig } from "./config";
import type { SkillBuilderTemplate } from "./skill-builder";

export interface SkillBuilderRefinement {
  mode: "rules_only" | "ai";
  confidence: number;
  changed_fields: string[];
  review_notes: string[];
  fallback_reason?: string;
}

export interface SkillBuilderRefineInput {
  sample: TaskSample;
  ruleTemplate: SkillBuilderTemplate;
}

export interface SkillBuilderRefineResult {
  template: SkillBuilderTemplate;
  refinement: SkillBuilderRefinement;
}

export interface SkillBuilderRefiner {
  refine(input: SkillBuilderRefineInput): Promise<SkillBuilderRefineResult>;
}

export class RulesOnlySkillBuilderRefiner implements SkillBuilderRefiner {
  async refine(input: SkillBuilderRefineInput): Promise<SkillBuilderRefineResult> {
    return {
      template: input.ruleTemplate,
      refinement: {
        mode: "rules_only",
        confidence: 0.55,
        changed_fields: [],
        review_notes: ["未启用语义增强，建议人工核对用途、触发场景和输出形式。"]
      }
    };
  }
}

function compact(value: string | undefined, max: number): string {
  return (value ?? "").replace(/\s+/g, " ").trim().slice(0, max);
}

function changedFields(before: SkillBuilderTemplate, after: SkillBuilderTemplate): string[] {
  const fields: Array<keyof SkillBuilderTemplate> = ["name", "purpose", "triggers", "inputs", "process", "output", "examples"];
  return fields.filter((field) => JSON.stringify(before[field]) !== JSON.stringify(after[field]));
}

function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === "string").map((item) => item.trim()).filter(Boolean);
}

function normalizeTemplate(value: unknown, fallback: SkillBuilderTemplate): SkillBuilderTemplate | null {
  if (!value || typeof value !== "object") return null;
  const object = value as Record<string, unknown>;
  const triggers = object.triggers && typeof object.triggers === "object" ? object.triggers as Record<string, unknown> : {};
  const template: SkillBuilderTemplate = {
    name: typeof object.name === "string" && object.name.trim() ? object.name.trim() : fallback.name,
    purpose: typeof object.purpose === "string" && object.purpose.trim() ? object.purpose.trim() : fallback.purpose,
    triggers: {
      use_when: asStringArray(triggers.use_when),
      do_not_use_when: asStringArray(triggers.do_not_use_when)
    },
    inputs: asStringArray(object.inputs),
    process: asStringArray(object.process),
    output: asStringArray(object.output),
    examples: fallback.examples
  };
  if (template.triggers.use_when.length === 0) template.triggers.use_when = fallback.triggers.use_when;
  if (template.triggers.do_not_use_when.length === 0) template.triggers.do_not_use_when = fallback.triggers.do_not_use_when;
  if (template.inputs.length === 0) template.inputs = fallback.inputs;
  if (template.process.length === 0) template.process = fallback.process;
  if (template.output.length === 0) template.output = fallback.output;
  return template;
}

function parseJsonObject(text: string): Record<string, unknown> | null {
  try {
    return JSON.parse(text) as Record<string, unknown>;
  } catch {
    const match = text.match(/\{[\s\S]*\}/);
    if (!match) return null;
    try {
      return JSON.parse(match[0]) as Record<string, unknown>;
    } catch {
      return null;
    }
  }
}

export class OpenAISkillBuilderRefiner implements SkillBuilderRefiner {
  constructor(private readonly apiKey: string, private readonly model = "gpt-4.1-mini") {}

  async refine(input: SkillBuilderRefineInput): Promise<SkillBuilderRefineResult> {
    try {
      const response = await fetch("https://api.openai.com/v1/chat/completions", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${this.apiKey}`
        },
        body: JSON.stringify({
          model: this.model,
          temperature: 0.1,
          messages: [
            {
              role: "system",
              content: [
                "You refine a six-part SkillSense skill template.",
                "Return JSON only.",
                "Do not invent examples.",
                "Preserve the six fields: name, purpose, triggers, inputs, process, output, examples.",
                "Use Chinese user-facing wording.",
                "If the rule template misreads the task, correct the workflow purpose and output."
              ].join("\n")
            },
            {
              role: "user",
              content: JSON.stringify({
                raw_task_excerpt: compact(input.sample.raw_prompt, 1600),
                assistant_summary: compact(input.sample.raw_assistant_summary, 600),
                rule_template: input.ruleTemplate,
                expected_json_shape: {
                  refined_template: input.ruleTemplate,
                  confidence: 0.0,
                  changed_fields: ["name"],
                  review_notes: ["why fields changed"]
                }
              })
            }
          ]
        })
      });
      if (!response.ok) {
        return this.fallback(input, `openai_http_${response.status}`);
      }
      const payload = await response.json() as { choices?: Array<{ message?: { content?: string } }> };
      const content = payload.choices?.[0]?.message?.content ?? "";
      const parsed = parseJsonObject(content);
      const template = normalizeTemplate(parsed?.refined_template, input.ruleTemplate);
      if (!parsed || !template) return this.fallback(input, "invalid_model_json");
      const confidence = typeof parsed.confidence === "number" ? Math.max(0, Math.min(1, parsed.confidence)) : 0.7;
      const changed = asStringArray(parsed.changed_fields);
      const notes = asStringArray(parsed.review_notes);
      return {
        template,
        refinement: {
          mode: "ai",
          confidence,
          changed_fields: changed.length ? changed : changedFields(input.ruleTemplate, template),
          review_notes: notes
        }
      };
    } catch (error) {
      return this.fallback(input, error instanceof Error ? error.message : String(error));
    }
  }

  private fallback(input: SkillBuilderRefineInput, reason: string): SkillBuilderRefineResult {
    return {
      template: input.ruleTemplate,
      refinement: {
        mode: "rules_only",
        confidence: 0.5,
        changed_fields: [],
        review_notes: ["语义增强不可用，已保留规则生成的模板。"],
        fallback_reason: reason
      }
    };
  }
}

export function defaultSkillBuilderRefiner(disabled = false): SkillBuilderRefiner {
  if (disabled) return new RulesOnlySkillBuilderRefiner();
  const config = loadConfig();
  const configuredEnv = config.model.api_key_env ?? "SKILLSENSE_API_KEY";
  const apiKey = process.env[configuredEnv] || process.env.SKILLSENSE_API_KEY || process.env.OPENAI_API_KEY;
  const providerAllowsOpenAI = config.model.provider === "openai" || Boolean(apiKey);
  if (providerAllowsOpenAI && apiKey) return new OpenAISkillBuilderRefiner(apiKey, process.env.SKILLSENSE_MODEL || "gpt-4.1-mini");
  return new RulesOnlySkillBuilderRefiner();
}
