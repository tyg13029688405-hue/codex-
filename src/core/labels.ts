import { TaxonomyLabel } from "../types";

export function normalizeLabel(value: string): string {
  const raw = value.trim();
  if (!raw) return "";
  if (["unknown", "unknown.unknown", "other", "other.other"].includes(raw)) return "unknown.other";
  if (raw === "package_manifest") return "repo_context.package_manifest";
  if (raw === "shell_command") return "code.shell_command";
  return raw;
}

export function parseLabel(value: string): TaxonomyLabel {
  const normalized = normalizeLabel(value);
  const [category, subtype] = normalized.includes(".")
    ? normalized.split(".", 2)
    : ["unknown", "other"];
  return { category: category || "unknown", subtype: subtype || "other" };
}

export function labelToString(label: TaxonomyLabel): string {
  return normalizeLabel(`${label.category}.${label.subtype}`);
}

export function parseLabelSet(value: string | undefined): string[] {
  if (!value) return [];
  return [...new Set(value.split(";").map(normalizeLabel).filter(Boolean))].sort();
}

export function labelsToStringSet(labels: TaxonomyLabel[]): string[] {
  return [...new Set(labels.map(labelToString).filter(Boolean))].sort();
}

export function constraintSet(value: string | undefined): string[] {
  if (!value) return [];
  return [...new Set(value.split(";").map((item) => item.trim()).filter(Boolean))].sort();
}
