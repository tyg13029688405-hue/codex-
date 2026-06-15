import fs from "node:fs";
import path from "node:path";
import { paths } from "./paths";
import { writeJson } from "./fs";

export type TaxonomyConfig = Record<string, Record<string, string[]>>;

export function defaultTaxonomyPath(): string {
  return path.resolve(__dirname, "..", "..", "config", "default-taxonomy.json");
}

export function loadTaxonomy(): TaxonomyConfig {
  const userPath = paths.taxonomy;
  const source = fs.existsSync(userPath) ? userPath : defaultTaxonomyPath();
  return JSON.parse(fs.readFileSync(source, "utf8")) as TaxonomyConfig;
}

export function ensureUserTaxonomy(): void {
  if (fs.existsSync(paths.taxonomy)) return;
  writeJson(paths.taxonomy, loadTaxonomy());
}
