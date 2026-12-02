import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { GoldenCase } from "@/lib/rag/retrieval-metrics";
import type { EvaluationRun } from "@/lib/eval/runner";
import { renderSweep, sweepThresholds, SweepInputError } from "@/lib/eval/sweep";
import { retrievalConfig } from "@/lib/rag/config";
import { redactHosts } from "@/lib/eval/redact";

// E5: offline threshold sweep. Reads a baseline or iteration run JSON; makes NO model, embedding, database or network call.
//   npm run eval-sweep -- --from=eval/results/baseline/run-<stamp>.json [--out=eval/results/sweep]
const root = path.resolve(__dirname, "..");
const arg = (n: string) => process.argv.find((a) => a.startsWith(`--${n}=`))?.slice(n.length + 3) ?? null;
const from = arg("from");
if (!from) { console.error("usage: npm run eval-sweep -- --from=<baseline run json> [--out=<dir>]"); process.exit(2); }
try {
  const run = JSON.parse(readFileSync(path.resolve(from), "utf8")) as EvaluationRun;
  const golden = JSON.parse(readFileSync(path.join(root, "eval/golden.json"), "utf8")) as GoldenCase[];
  const cfg = retrievalConfig(process.env);
  const baselineMinSim = Number(run.meta.config?.retrieval_min_sim ?? cfg.minSim);
  const res = sweepThresholds(run, golden, { baselineMinSim, abstainMaxLexCov: Number(run.meta.config?.retrieval_abstain_max_lexcov ?? cfg.abstainMaxLexCov) });
  const dir = path.resolve(arg("out") ?? path.join(root, "eval/results/sweep"));
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, "sweep.md"), redactHosts(renderSweep(res)));
  writeFileSync(path.join(dir, "sweep.json"), redactHosts(JSON.stringify(res, null, 2)) + "\n");
  console.log(renderSweep(res));
} catch (e) {
  console.error(e instanceof SweepInputError ? `REFUSED: ${e.message}` : e instanceof Error ? e.message : "sweep failed");
  process.exit(e instanceof SweepInputError ? 2 : 1);
}
