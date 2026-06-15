import fs from "node:fs";
import path from "node:path";
import { paths } from "./paths";
import { writeJson } from "./fs";

export interface AliasConfig {
  task_type: Record<string, string[]>;
  input_dependencies: Record<string, string[]>;
  output_formats: Record<string, string[]>;
}

export type OutputGoalMap = Record<string, string>;
export type ConstraintLexicon = Record<string, string[]>;

function configPath(file: string): string {
  return path.resolve(__dirname, "..", "..", "config", file);
}

function loadJson<T>(userPath: string, defaultFile: string): T {
  const source = fs.existsSync(userPath) ? userPath : configPath(defaultFile);
  return JSON.parse(fs.readFileSync(source, "utf8")) as T;
}

export function loadAliases(): AliasConfig {
  return loadJson<AliasConfig>(paths.aliases, "default-aliases.json");
}

export function loadOutputGoalMap(): OutputGoalMap {
  return loadJson<OutputGoalMap>(paths.outputGoalMap, "default-output-goal-map.json");
}

export function loadConstraintLexicon(): ConstraintLexicon {
  return loadJson<ConstraintLexicon>(paths.constraintLexicon, "default-constraint-lexicon.json");
}

export function ensureExtractorConfigs(): void {
  if (!fs.existsSync(paths.aliases)) writeJson(paths.aliases, loadAliases());
  if (!fs.existsSync(paths.outputGoalMap)) writeJson(paths.outputGoalMap, loadOutputGoalMap());
  if (!fs.existsSync(paths.constraintLexicon)) writeJson(paths.constraintLexicon, loadConstraintLexicon());
}
