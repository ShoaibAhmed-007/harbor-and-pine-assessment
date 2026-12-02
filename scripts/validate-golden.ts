import { readFileSync, readdirSync, existsSync } from "node:fs";
import path from "node:path";
import { parseSopMarkdown, type ParsedDocument } from "@/lib/ingest/parse";
import type { GoldenCase } from "@/lib/rag/retrieval-metrics";
import { validateGolden } from "@/lib/eval/validate";
import { loadVariants } from "@/lib/eval/variants";

// A12 golden-set validation. Needs only files (eval/golden.json, eval/golden-probes.json, /sops, eval/fixtures), so it runs in CI.
//   npm run validate-golden
const root = path.resolve(__dirname, "..");
function parseDir(dir: string): ParsedDocument[] | null {
  if (!existsSync(dir)) return null;
  return readdirSync(dir).filter((f) => f.endsWith(".md")).sort().map((f) => parseSopMarkdown(readFileSync(path.join(dir, f), "utf8"), f));
}
const golden = JSON.parse(readFileSync(path.join(root, "eval/golden.json"), "utf8")) as GoldenCase[];
const probes = JSON.parse(readFileSync(path.join(root, "eval/golden-probes.json"), "utf8")) as Record<string, string>;
const corpus = parseDir(path.join(root, "sops"));
if (!corpus?.length) { console.error("BLOCKED: /sops not found"); process.exit(2); }
const r = validateGolden({ golden, corpus, fixtures: parseDir(path.join(root, "eval/fixtures")), probes });
const v = loadVariants();
const rv = validateGolden({ golden: v.cases, corpus, fixtures: parseDir(path.join(root, "eval/fixtures")), probes: v.probes, holdoutExpected: [] });
if (v.cases.length !== 4 || v.cases.some((c) => !/^V0[1-4]$/.test(c.id))) rv.problems.push("the injection variants file must hold exactly V01 to V04");
r.problems.push(...rv.problems.map((p) => `[variants] ${p}`));
console.log(JSON.stringify({ ...r.stats, variants: rv.stats.cases }));
for (const n of r.notes) console.log(`note: ${n}`);
if (r.problems.length) { for (const p of r.problems) console.error(`PROBLEM: ${p}`); console.error(`validate-golden FAILED: ${r.problems.length} problem(s)`); process.exit(1); }
console.log("validate-golden OK: zero problems");
