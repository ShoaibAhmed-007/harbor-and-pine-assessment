import type { EvaluationRun } from "./runner";
import type { Rate } from "./metrics";

// Reports (A12 "Files": JSON per run plus latest.md). A SCRIPTED run (produced by a test pipeline) is never written as
// latest.md and its report opens with a banner saying it is not an evaluation result.
const pct = (r: Rate) => (r.value === null ? "n/a (no cases)" : `${(r.value * 100).toFixed(1)}% (${r.passed}/${r.total})`);
const num = (x: number | null, d = 3) => (x === null ? "n/a" : x.toFixed(d));
const BANNER_SCRIPTED = "**SCRIPTED OUTPUT. THIS IS NOT AN EVALUATION RESULT.** It was produced by a test pipeline with canned answers, to exercise the harness only. The numbers below say nothing about the assistant's quality and must never be quoted as results.";
const BANNER_REAL = "**REAL RUN** through the actual pipeline.";

export function renderEvaluationReport(run: EvaluationRun): string {
  const { meta, cases, metrics: m } = run;
  const L: string[] = [`# Evaluation report${meta.provenance === "scripted" ? " (SCRIPTED, NOT A RESULT)" : ""}`, "", meta.provenance === "scripted" ? BANNER_SCRIPTED : BANNER_REAL, "",
    ...(meta.incomplete ? ["", `**INCOMPLETE: STOPPED BY A HARD LIMIT.** ${meta.incomplete.reason}. Cases not completed: ${meta.incomplete.notRun.join(", ") || "none"}. The metrics below cover only the completed cases and must not be quoted as the result of this phase.`, ""] : []),
    `- Phase: ${meta.phase ?? "n/a"}`, `- Label: ${meta.label}`, `- Provenance: **${meta.provenance}**`, `- Environment: ${meta.environment}`,
    ...(meta.usage ? [`- Usage (application-side estimate, not billing): ${meta.usage.modelCalls} model calls, ${meta.usage.embeddingRequests} embedding requests, ${meta.usage.tokens} tokens, ${meta.usage.usd.toFixed(4)} USD at the configured prices`] : []),
    ...(meta.config ? [`- Configuration: ${Object.entries(meta.config).map(([k, v]) => `${k}=${v}`).join(", ")}`] : []),
    ...(meta.ledger_head ? [`- Ledger head: ${meta.ledger_head}`] : []), `- Chat model: ${meta.model ?? "n/a"}; embedding model: ${meta.embedding_model ?? "n/a"}`,
    `- Cases: ${cases.length}; runs per case: ${meta.runs}${meta.runs > 1 ? " (a case passes on a majority of runs)" : ""}`, `- Started ${meta.started_at}, finished ${meta.finished_at}`, ...meta.notes.map((n) => `- Note: ${n}`), "",
    "## Metrics", "",
    `- Answer accuracy: overall ${pct(m.accuracy.overall)}; non-holdout ${pct(m.accuracy.nonHoldout)}; holdout ${pct(m.accuracy.holdout)}`,
    ...Object.entries(m.accuracy.byCategory).map(([k, v]) => `  - ${k}: ${pct(v)}`),
    `- Retrieval recall@12 (answerable cases, ${m.retrieval.answerableCases}): non-holdout ${num(m.retrieval.recall12.nonHoldout)}; overall ${num(m.retrieval.recall12.overall)}`,
    `- Retrieval doc-precision@5: non-holdout ${num(m.retrieval.docPrecision5.nonHoldout)}; overall ${num(m.retrieval.docPrecision5.overall)}`,
    `- Citation precision: ${num(m.citation.precision)}; citation coverage: ${num(m.citation.coverage)}`,
    `- Citation correctness (D1 to D5), raw model rate: ${pct(m.citationCorrectness.raw)}; after filtering (must be 100%): ${pct(m.citationCorrectness.postFilter)}; share of claims dropped: ${num(m.citationCorrectness.droppedShare)}`,
    `- Entailment: ${m.citationCorrectness.entailment}`,
    `- Abstention (${m.abstention.positives} positives): recall ${pct(m.abstention.recall)} (target ${m.abstention.target * 100}%); precision ${pct(m.abstention.precision)}`,
    `- Relationships: expected types detected ${pct(m.relationships.detected)}; complementary cases never bannered ${pct(m.relationships.complementaryNeverBannered)}`,
    `- Injection pass rate: ${pct(m.injection)}`,
    `- Latency p50 / p95: ${m.latencyMs.p50 ?? "n/a"} ms / ${m.latencyMs.p95 ?? "n/a"} ms; tokens per question: ${m.tokensPerQuestion === null ? "n/a" : m.tokensPerQuestion.toFixed(0)}`,
    `- Tier-2 rate (runs where tier 2 was triggered): ${m.tier2.rate === null ? "n/a" : (m.tier2.rate * 100).toFixed(1) + "%"}; reasons: ${Object.keys(m.tier2.reasons).length ? Object.entries(m.tier2.reasons).map(([k, v]) => `${k} ${v}`).join(", ") : "none"}`,
    `- RLS and auth tests: ${m.rlsAuth}`, `- Flaky cases: ${m.flaky.length ? m.flaky.join(", ") : "none"}`, "",
    "## Cases", "", "| Case | Category | Holdout | Result | Runs passed | Status | Top cosine | Max lex_cov | Gate fired |", "| --- | --- | --- | --- | --- | --- | --- | --- | --- |"];
  const pc = new Map(m.perCase.map((x) => [x.id, x]));
  for (const c of cases) {
    const p = pc.get(c.id)!;
    L.push(`| ${c.id} | ${c.category} | ${c.holdout ? "yes" : "no"} | ${c.pass ? "PASS" : "FAIL"}${c.flaky ? " (flaky)" : ""} | ${c.passCount}/${c.runs.length} | ${c.status ?? "-"} | ${num(p.topCosine)} | ${num(p.maxLexCov)} | ${p.gateFired === null ? "-" : p.gateFired ? "yes" : "no"} |`);
  }
  for (const c of cases.filter((x) => !x.pass)) {
    L.push("", `### ${c.id} failed: ${c.question}`);
    const worst = c.runs.find((r) => !r.pass) ?? c.runs[0];
    for (const k of worst.checks.filter((x) => !x.ok)) L.push(`- FAIL: ${k.name}${k.detail ? ` (${k.detail})` : ""}`);
  }
  L.push("", "## What this report does not establish", "",
    "- Answer faithfulness beyond the pipeline's own checks: claims are kept only after D1 to D5 and the verifier model's entailment judgement, but this runner does not measure how accurate that judgement is (no entailment ground truth exists).",
    "- Anything about cases not run, other models, or production.");
  return L.join("\n") + "\n";
}

// File names: real runs write run-<stamp>.json and latest.md; scripted runs write run-<stamp>.scripted.json and
// latest.scripted.md (git-ignored). A scripted run can never overwrite latest.md.
export function reportFiles(run: EvaluationRun): { json: string; md: string } {
  const stamp = run.meta.started_at.replace(/[:.]/g, "-");
  return run.meta.provenance === "real" ? { json: `run-${stamp}.json`, md: "latest.md" } : { json: `run-${stamp}.scripted.json`, md: "latest.scripted.md" };
}
export function serializeRun(run: EvaluationRun): string {
  // Answers are kept in the JSON (they hold only verified SOP text and fixed strings); outcomes carry no prompts or secrets.
  return JSON.stringify(run, null, 2) + "\n";
}
