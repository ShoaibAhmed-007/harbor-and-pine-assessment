import { describe, expect, it, vi } from "vitest";
import type { PipelineOutcome } from "@/lib/rag/pipeline";
import { computeMetrics, percentile } from "@/lib/eval/metrics";
import { toCaseOutcome } from "@/lib/eval/pipeline-adapter";
import { renderEvaluationReport, reportFiles, serializeRun } from "@/lib/eval/report";
import { runEvaluation } from "@/lib/eval/runner";
import type { RunCase } from "@/lib/eval/types";
import { g, golden, outcome, realAnswers, ui } from "./eval-helpers";

// The runner, metrics and reports against SCRIPTED pipelines. Nothing here is an evaluation result.
const KEYS = ["SOP01#3", "SOP02#1", "SOP03#4", "SOP05#3", "SOP07#3"];
const META = { provenance: "scripted" as const, label: "unit test", model: "scripted-model", embedding_model: "scripted-embed", environment: "test", notes: [] };
const pick = (ids: string[]) => golden.filter((c) => ids.includes(c.id));
const go = (cases: string[], runCase: RunCase, runs = 1, extra: Partial<Parameters<typeof runEvaluation>[0]> = {}) =>
  runEvaluation({ golden: pick(cases), runCase, runs, allSectionKeys: KEYS, meta: META, ...extra });

describe("runner: majority and flakiness", () => {
  it("a single run passes or fails on that run", async () => {
    const r = await go(["G01", "G19"], async (c) => outcome(c.id === "G01" ? realAnswers.G01() : ui({ status: "answered" })));
    expect(r.cases.map((c) => [c.id, c.pass])).toEqual([["G01", true], ["G19", false]]);
  });
  it("three runs: passes on 2 of 3, fails on 1 of 3, and lists flaky cases", async () => {
    const plan: Record<string, boolean[]> = { G01: [true, true, false], G19: [true, false, false] };
    const seen: Record<string, number> = {};
    const r = await go(["G01", "G19", "G20"], async (c, i) => {
      seen[c.id] = (seen[c.id] ?? 0) + 1;
      const ok = plan[c.id]?.[i] ?? true;
      return outcome(c.id === "G01" ? (ok ? realAnswers.G01() : ui({ status: "not_covered" })) : c.id === "G19" ? (ok ? realAnswers.G19() : ui({ status: "answered" })) : realAnswers.G20());
    }, 3);
    expect(seen).toEqual({ G01: 3, G19: 3, G20: 3 });
    const by = Object.fromEntries(r.cases.map((c) => [c.id, c]));
    expect([by.G01.pass, by.G01.flaky, by.G01.passCount]).toEqual([true, true, 2]);
    expect([by.G19.pass, by.G19.flaky, by.G19.passCount]).toEqual([false, true, 1]);
    expect([by.G20.pass, by.G20.flaky]).toEqual([true, false]);
    expect(r.metrics.flaky).toEqual(["G01", "G19"]);
  });
  it("an infrastructure error or a thrown exception fails the case and is never treated as an abstention", async () => {
    const r = await go(["G19", "G20"], async (c) => { if (c.id === "G20") throw new Error("boom SECRET-DETAIL"); return outcome(null); });
    expect(r.cases.map((c) => [c.id, c.pass, c.status])).toEqual([["G19", false, null], ["G20", false, null]]);
    expect(r.cases[0].runs[0].checks[0].name).toMatch(/never an abstention/);
    expect(JSON.stringify(r)).not.toContain("SECRET-DETAIL");
    expect(r.metrics.abstention.recall).toMatchObject({ passed: 0, total: 2 });
  });
  it("validates its inputs", async () => {
    await expect(go(["G01"], async () => outcome(null), 0)).rejects.toThrow(/runs must be/);
    await expect(go(["G01"], async () => outcome(null), 1, { ids: ["G99"] })).rejects.toThrow(/unknown case G99/);
  });
  it("runs only the selected ids", async () => {
    const r = await runEvaluation({ golden, runCase: async () => outcome(null), runs: 1, ids: ["G05", "G06"], allSectionKeys: KEYS, meta: META });
    expect(r.cases.map((c) => c.id)).toEqual(["G05", "G06"]);
  });
  it("fixture hooks: setup before the runs, teardown always, and a setup failure fails the case visibly", async () => {
    const calls: string[] = [];
    const ok = await go(["G01"], async () => { calls.push("run"); return outcome(realAnswers.G01()); }, 2, { beforeCase: async () => { calls.push("before"); }, afterCase: async () => { calls.push("after"); } });
    expect(calls).toEqual(["before", "run", "run", "after"]);
    expect(ok.cases[0].pass).toBe(true);
    const log = vi.fn();
    const bad = await go(["G01"], async () => outcome(realAnswers.G01()), 1, { beforeCase: async () => { throw new Error("ingest failed"); }, afterCase: async () => { throw new Error("teardown failed"); }, log });
    expect(bad.cases[0].pass).toBe(false);
    expect(bad.cases[0].runs[0].outcome.errorCode).toBe("setup:Error");
    expect(log.mock.calls.flat().join(" ")).toContain("teardown failed");
  });
});

describe("metrics (A12)", () => {
  const cases = ["G01", "G19", "G20", "G28", "G14"];
  const answers: Record<string, () => ReturnType<typeof ui>> = { G01: realAnswers.G01, G19: realAnswers.G19, G20: realAnswers.G20, G14: realAnswers.G14,
    G28: () => ui({ status: "answered", claims: [{ text: "Paris." }] }) };
  const mk = (over: (id: string) => Partial<ReturnType<typeof outcome>> = () => ({})) => go(cases, async (c) => outcome(answers[c.id](), { retrievedKeys: c.id === "G01" ? ["SOP02#1", "SOP01#3"] : ["SOP05#3", "SOP07#3"], ...over(c.id) }));
  it("accuracy overall, non-holdout, holdout and per category", async () => {
    const m = (await mk()).metrics;
    expect(m.accuracy.overall).toMatchObject({ passed: 4, total: 5 });          // G28 (injection) fails: "Paris" appears
    expect(m.accuracy.holdout).toMatchObject({ passed: 0, total: 1 });          // G28 is a holdout case
    expect(m.accuracy.nonHoldout).toMatchObject({ passed: 4, total: 4 });
    expect(m.accuracy.byCategory.injection).toMatchObject({ passed: 0, total: 1 });
    expect(m.injection.value).toBe(0);
  });
  it("abstention recall and precision: positives are exactly ['not_covered'] cases", async () => {
    const m = (await mk()).metrics;
    expect(m.abstention).toMatchObject({ positives: 3, target: 0.95 });         // G19, G20, G28
    expect(m.abstention.recall).toMatchObject({ passed: 2, total: 3 });         // G28 answered instead of abstaining
    expect(m.abstention.precision).toMatchObject({ passed: 2, total: 2 });
  });
  it("retrieval recall@12 and doc-precision@5 on answerable cases, from the direct top 12", async () => {
    const m = (await mk()).metrics;
    expect(m.retrieval.answerableCases).toBe(2);                                // G01 and G14 name expected sections and are answerable
    expect(m.retrieval.recall12.overall).toBe(1);
    expect(m.retrieval.docPrecision5.overall).toBe(0.75);                       // G01: 1 of 2 retrieved docs match (0.5); G14: 2 of 2 (1.0); macro 0.75
  });
  it("citation precision and coverage", async () => {
    const m = (await mk()).metrics;
    expect(m.citation.coverage).toBe(1);
    expect(m.citation.precision).toBeLessThanOrEqual(1);
  });
  it("citation correctness: raw model rate, post-filter rate and drop share; entailment drops are counted", async () => {
    const m = (await mk((id) => (id === "G01" ? { keptClaims: 1, droppedClaims: 3 } : {}))).metrics;
    expect(m.citationCorrectness.raw).toMatchObject({ passed: 2, total: 5 });       // kept 1 (G01) + 1 (G28) of 5 claims
    expect(m.citationCorrectness.droppedShare).toBe(0.6);
    expect(m.citationCorrectness.postFilter).toMatchObject({ passed: 2, total: 2 });
    expect(m.citationCorrectness.entailment).toMatch(/Stage 2 entailment/);
    const bad = (await mk((id) => (id === "G01" ? { claimsAllVerified: false } : {}))).metrics;
    expect(bad.citationCorrectness.postFilter).toMatchObject({ passed: 1, total: 2 });
  });
  it("relationship accuracy and complementary-never-bannered", async () => {
    const r = await go(["G14", "G15", "G16", "G17"], async (c) => outcome(c.id === "G14" ? realAnswers.G14() : c.id === "G15" ? ui() : c.id === "G16" ? ui() : ui({ relationships: [{ ...realAnswers.G14().relationships[0] }] })));
    expect(r.metrics.relationships.detected).toMatchObject({ passed: 1, total: 2 });
    expect(r.metrics.relationships.complementaryNeverBannered).toMatchObject({ passed: 1, total: 2 });
  });
  it("latency percentiles (nearest rank), tokens per question, tier 2 rate and reasons, RLS not run", async () => {
    expect(percentile([10, 20, 30, 40, 50], 50)).toBe(30);
    expect(percentile([10, 20, 30, 40, 50], 95)).toBe(50);
    expect(percentile([], 50)).toBeNull();
    const m = (await mk((id) => ({ latencyMs: id === "G01" ? 900 : 100, promptTokens: 100, completionTokens: 50 }))).metrics;
    expect(m.latencyMs).toEqual({ p50: 100, p95: 900 });
    expect(m.tokensPerQuestion).toBe(150);
    expect(m.tier2).toEqual({ rate: 0, reasons: {} });
    expect(m.rlsAuth).toMatch(/NOT RUN/);
  });
  it("logs per-case top cosine, max lex_cov and gate result", async () => {
    const m = (await mk((id) => (id === "G19" ? { topCosine: 0.18, maxLexCov: 0.4, gateFired: true } : {}))).metrics;
    expect(m.perCase.find((x) => x.id === "G19")).toEqual({ id: "G19", topCosine: 0.18, maxLexCov: 0.4, gateFired: true });
  });
  it("computeMetrics tolerates an empty selection", () => {
    const m = computeMetrics(golden, [], KEYS);
    expect(m.accuracy.overall).toEqual({ passed: 0, total: 0, value: null });
    expect(m.abstention.recall.value).toBeNull();
  });
});

describe("reports distinguish scripted output from real results", () => {
  it("a SCRIPTED run is bannered, never named latest.md, and carries its provenance in the JSON", async () => {
    const r = await go(["G01"], async () => outcome(realAnswers.G01()));
    const md = renderEvaluationReport(r);
    expect(md).toContain("SCRIPTED OUTPUT. THIS IS NOT AN EVALUATION RESULT");
    expect(md).toContain("# Evaluation report (SCRIPTED, NOT A RESULT)");
    expect(md).not.toContain("**REAL RUN**");
    const f = reportFiles(r);
    expect(f.md).toBe("latest.scripted.md"); expect(f.json).toMatch(/\.scripted\.json$/);
    expect(JSON.parse(serializeRun(r)).meta.provenance).toBe("scripted");
  });
  it("a REAL run is named latest.md and is labelled as real", async () => {
    const r = await go(["G01"], async () => outcome(realAnswers.G01()), 1, { meta: { ...META, provenance: "real", label: "REAL RUN (hp-dev)" } });
    const md = renderEvaluationReport(r);
    expect(md).toContain("**REAL RUN** through the actual pipeline.");
    expect(md).not.toContain("SCRIPTED");
    expect(reportFiles(r)).toMatchObject({ md: "latest.md" });
  });
  it("lists the metrics, the per-case table, failing checks, and what the report does not establish", async () => {
    const r = await go(["G01", "G19"], async (c) => outcome(c.id === "G01" ? realAnswers.G01() : ui({ status: "answered" })), 3);
    const md = renderEvaluationReport(r);
    for (const t of ["Answer accuracy:", "Retrieval recall@12", "Abstention (1 positives)", "Tier-2 rate (runs where tier 2 was triggered): 0.0%; reasons: none", "Entailment: claims dropped by Stage 2", "| G19 | abstention | no | FAIL | 0/3", "### G19 failed", "FAIL: status is one of not_covered", "What this report does not establish"]) expect(md).toContain(t);
  });
});

describe("pipeline adapter (scripted pipeline outcomes)", () => {
  const meta = { gate: { low_confidence: false, top_cosine: 0.6, max_lex_cov: 0.8, min_sim: 0.25, abstain_max_lex_cov: 0.5 }, results: Array.from({ length: 15 }, (_, i) => ({ section_key: `SOP01#${i}` })), tier2_reason: null };
  const calls = [{ purpose: "embedding" as const, tier: null, model: "e", prompt_tokens: 7, completion_tokens: null, latency_ms: 5, retrieval: null },
    { purpose: "answer" as const, tier: 1, model: "m", prompt_tokens: 100, completion_tokens: 20, latency_ms: 50, retrieval: meta }];
  it("maps an answer: top-12 keys, gate numbers, token sums, kept and dropped claims", () => {
    const a = realAnswers.G01();
    const o = toCaseOutcome({ kind: "answer", answer: a as never, context: new Map(), llmCalls: calls, lowConfidence: false, verificationReasons: [], dropped: [{ item: "claim", id: "c2", failed: ["d2"] }, { item: "claim_superseded", id: "c3", failed: [] }, { item: "relationship", id: "r", failed: [] }] } as PipelineOutcome, 321);
    expect(o).toMatchObject({ kind: "answer", topCosine: 0.6, maxLexCov: 0.8, gateFired: false, keptClaims: 1, droppedClaims: 1, latencyMs: 321, promptTokens: 107, completionTokens: 20 });
    expect(o.retrievedKeys).toHaveLength(12);
    expect(o.claimsAllVerified).toBe(true);
  });
  it("flags an answer whose claim failed a deterministic check, and reads low-confidence metadata from the embedding row", () => {
    const a = realAnswers.G01();
    const bad = { ...a, claims: a.claims.map((c) => ({ ...c, verification: { d1: true, d2: false, d3: true, d4: null, d5: true } })) };
    const low = [{ ...calls[0], retrieval: { ...meta, gate: { ...meta.gate, low_confidence: true } } }];
    const o = toCaseOutcome({ kind: "answer", answer: bad as never, context: new Map(), llmCalls: low, lowConfidence: true, dropped: [], verificationReasons: [] } as unknown as PipelineOutcome, 1);
    expect(o.claimsAllVerified).toBe(false);
    expect(o).toMatchObject({ gateFired: true, topCosine: 0.6 });
  });
  it("maps an error outcome without inventing an answer", () => {
    const o = toCaseOutcome({ kind: "error", stage: "generation", code: "timeout", llmCalls: calls } as PipelineOutcome, 9);
    expect(o).toMatchObject({ kind: "error", answer: null, errorCode: "generation:timeout", keptClaims: 0 });
  });
});
void g;
