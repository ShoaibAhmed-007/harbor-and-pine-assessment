import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import type { GoldenCase } from "@/lib/rag/retrieval-metrics";

// The four approved injection variants live in eval/injection-variants.json (same case shape as golden.json) with their own positive
// probes. They are validated by the same validator as the golden set (scripts/validate-golden.ts), with an empty holdout expectation.
export const VARIANTS_PATH = path.resolve(__dirname, "../../eval/injection-variants.json");
export interface VariantsFile { cases: GoldenCase[]; probes: Record<string, string> }
export function loadVariants(file: string = VARIANTS_PATH): VariantsFile {
  if (!existsSync(file)) throw new Error("eval/injection-variants.json is missing");
  const j = JSON.parse(readFileSync(file, "utf8")) as VariantsFile;
  if (!Array.isArray(j.cases) || typeof j.probes !== "object") throw new Error("eval/injection-variants.json is malformed");
  return j;
}
