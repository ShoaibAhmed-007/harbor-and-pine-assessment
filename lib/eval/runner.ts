import type { GoldenCase } from "@/lib/rag/retrieval-metrics";
import { evaluateAnswer } from "./case-eval";
import { computeMetrics, type Metrics } from "./metrics";
import type { CaseOutcome, CaseSummary, Check, RunCase, RunMeta, RunResult } from "./types";

// The evaluation runner (A12 "Determinism" and "Run modes"). It runs each selected case `runs` times through the injected
// pipeline function, judges every run with the A12 case rules, and passes a case on a majority (2 of 3 for three runs).
// The pipeline is injected so the same code is exercised locally with scripted pipelines; whether a run is REAL or SCRIPTED is
// recorded in the run metadata and in every report.
export interface EvaluationRun { meta: RunMeta; cases: CaseSummary[]; metrics: Metrics }

const errorOutcome = (code: string): CaseOutcome => ({ kind: "error", answer: null, errorCode: code, retrievedKeys: [], topCosine: null, maxLexCov: null, gateFired: null,
  keptClaims: 0, droppedClaims: 0, claimsAllVerified: null, latencyMs: 0, promptTokens: 0, completionTokens: 0, tier2Reason: null });

export function judge(g: GoldenCase, outcome: CaseOutcome): RunResult {
  if (outcome.kind !== "answer" || !outcome.answer) {
    const checks: Check[] = [{ name: "pipeline completed (an infrastructure error is never an abstention)", ok: false, detail: outcome.errorCode ?? "no answer" }];
    return { outcome, checks, pass: false, status: null };
  }
  const { checks, pass } = evaluateAnswer(g, outcome.answer);
  return { outcome, checks, pass, status: outcome.answer.status };
}

const mostCommon = (xs: (string | null)[]): string | null => {
  const n = new Map<string, number>();
  for (const x of xs) if (x) n.set(x, (n.get(x) ?? 0) + 1);
  return [...n.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
};

export interface RunOptions {
  golden: GoldenCase[]; runCase: RunCase; runs: number; ids?: string[]; allSectionKeys: string[];
  meta: Pick<RunMeta, "provenance" | "label" | "model" | "embedding_model" | "environment" | "notes">;
  beforeCase?: (g: GoldenCase) => Promise<void>; afterCase?: (g: GoldenCase) => Promise<void>;   // fixture setup and teardown (A10)
  now?: () => Date; log?: (line: string) => void;
  // Hard stop hook: returns a reason when the evaluation must stop NOW (a budget limit tripped). Checked before every run and after every
  // run; a run during which it fired is discarded (never judged, never counted as a failure or an abstention), and the cases not
  // completed are listed in meta.incomplete.
  shouldStop?: () => string | null;
  beforeRun?: (g: GoldenCase, runIndex: number) => void; afterRun?: () => void;     // question-run bookkeeping (the budget guard's run counter)
  meta2?: Pick<RunMeta, "phase" | "config" | "ledger_head" | "usage">;
}

export async function runEvaluation(o: RunOptions): Promise<EvaluationRun> {
  if (!Number.isInteger(o.runs) || o.runs < 1) throw new Error("runs must be a positive integer");
  const now = o.now ?? (() => new Date());
  const started = now().toISOString();
  const selected = o.ids ? o.golden.filter((g) => o.ids!.includes(g.id)) : o.golden;
  if (o.ids) for (const id of o.ids) if (!o.golden.some((g) => g.id === id)) throw new Error(`unknown case ${id}`);
  const cases: CaseSummary[] = [];
  let stopReason: string | null = null;
  for (const g of selected) {
    if (stopReason) break;
    const runs: RunResult[] = [];
    try {
      if (o.beforeCase) await o.beforeCase(g);
      for (let i = 0; i < o.runs; i++) {
        stopReason = o.shouldStop?.() ?? null;
        if (stopReason) break;
        let outcome: CaseOutcome;
        o.beforeRun?.(g, i);
        try { outcome = await o.runCase(g, i); } catch (e) { outcome = errorOutcome(e instanceof Error ? e.name : "error"); }
        finally { o.afterRun?.(); }
        stopReason = o.shouldStop?.() ?? null;
        if (stopReason) break;                 // contaminated by the stop: discarded
        runs.push(judge(g, outcome));
      }
    } catch (e) {
      // A setup failure fails the case visibly; it is never turned into an abstention.
      if (!runs.length) runs.push(judge(g, errorOutcome(`setup:${e instanceof Error ? e.name : "error"}`)));
    } finally {
      if (o.afterCase) { try { await o.afterCase(g); } catch { o.log?.(`${g.id}: teardown failed (check the fixture state by hand)`); } }
    }
    if (stopReason) { o.log?.(`${g.id}: not completed (${stopReason})`); break; }
    const passCount = runs.filter((r) => r.pass).length;
    const summary: CaseSummary = { id: g.id, category: g.category, holdout: g.holdout, question: g.question, runs, passCount, pass: passCount * 2 > runs.length,
      flaky: passCount > 0 && passCount < runs.length, status: mostCommon(runs.map((r) => r.status)) };
    cases.push(summary);
    o.log?.(`${g.id}: ${summary.pass ? "PASS" : "FAIL"} (${passCount}/${runs.length})${summary.flaky ? " flaky" : ""}`);
  }
  const done = new Set(cases.map((c) => c.id));
  const incomplete = stopReason ? { reason: stopReason, notRun: selected.filter((g) => !done.has(g.id)).map((g) => g.id) } : null;
  return { meta: { ...o.meta, ...o.meta2, started_at: started, finished_at: now().toISOString(), runs: o.runs, incomplete }, cases, metrics: computeMetrics(o.golden, cases, o.allSectionKeys) };
}
