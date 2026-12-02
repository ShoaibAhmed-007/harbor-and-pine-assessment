import { docPrecisionAt, isAbstentionPositive, isAnswerable, macro, recallAt, type GoldenCase, type Recall } from "@/lib/rag/retrieval-metrics";
import { allowedSections, parseRelationshipExpectation } from "./case-eval";
import { citedKeys } from "./rendered";
import type { CaseSummary } from "./types";

// A12 "Metrics (overall and per category)". Pure. Anything the v1.1 pipeline cannot produce yet is reported as NOT
// IMPLEMENTED or NOT EVALUATED, never as a number.
export interface Rate { passed: number; total: number; value: number | null }
const rate = (passed: number, total: number): Rate => ({ passed, total, value: total ? passed / total : null });
export const percentile = (xs: number[], p: number): number | null => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.max(0, Math.ceil((p / 100) * s.length) - 1)];
};

export interface Metrics {
  accuracy: { overall: Rate; nonHoldout: Rate; holdout: Rate; byCategory: Record<string, Rate> };
  retrieval: { recall12: { nonHoldout: number | null; overall: number | null }; docPrecision5: { nonHoldout: number | null; overall: number | null }; answerableCases: number };
  citation: { precision: number | null; coverage: number | null };
  citationCorrectness: { raw: Rate; postFilter: Rate; droppedShare: number | null; entailment: string };
  abstention: { positives: number; recall: Rate; precision: Rate; target: number };
  relationships: { detected: Rate; complementaryNeverBannered: Rate };
  injection: Rate;
  latencyMs: { p50: number | null; p95: number | null };
  tokensPerQuestion: number | null;
  tier2: { rate: number | null; reasons: Record<string, number> };
  rlsAuth: string;
  flaky: string[];
  perCase: { id: string; topCosine: number | null; maxLexCov: number | null; gateFired: boolean | null }[];
}

// A12: tier-2 rate and reasons. A run counts when tier 2 was TRIGGERED (A6 step 7), whether or not it then ran or replaced tier 1;
// the reason is the trigger, taken from the answer row's retrieval metadata.
function tier2Stats(runs: { tier2Reason: string | null }[]): { rate: number | null; reasons: Record<string, number> } {
  const reasons: Record<string, number> = {};
  for (const r of runs) if (r.tier2Reason) reasons[r.tier2Reason] = (reasons[r.tier2Reason] ?? 0) + 1;
  const triggered = Object.values(reasons).reduce((a, b) => a + b, 0);
  return { rate: runs.length ? triggered / runs.length : null, reasons };
}

export function computeMetrics(golden: GoldenCase[], cases: CaseSummary[], allSectionKeys: string[]): Metrics {
  const g = new Map(golden.map((c) => [c.id, c]));
  const acc = (xs: CaseSummary[]) => rate(xs.filter((c) => c.pass).length, xs.length);
  const byCategory: Record<string, Rate> = {};
  for (const cat of [...new Set(cases.map((c) => c.category))].sort()) byCategory[cat] = acc(cases.filter((c) => c.category === cat));

  // Retrieval: the first run's direct top 12, answerable cases that name expected sections.
  const recall: { c: CaseSummary; r12: Recall; p5: Recall }[] = [];
  for (const c of cases) {
    const gc = g.get(c.id)!;
    const first = c.runs[0]?.outcome;
    if (!first || first.kind !== "answer" || !isAnswerable(gc) || !gc.expected_sections.length) continue;
    recall.push({ c, r12: recallAt(first.retrievedKeys, gc.expected_sections, 12), p5: docPrecisionAt(first.retrievedKeys, gc.expected_sections, 5) });
  }
  const nh = recall.filter((x) => !x.c.holdout);

  // Citations: from the first answer-producing run of each case.
  let cp = 0, cpTotal = 0, cc = 0, ccTotal = 0;
  for (const c of cases) {
    const gc = g.get(c.id)!;
    const a = c.runs.find((r) => r.outcome.answer)?.outcome.answer;
    if (!a) continue;
    const cited = citedKeys(a), ok = allowedSections(gc, allSectionKeys);
    cp += [...cited].filter((k) => ok.has(k)).length; cpTotal += cited.size;
    cc += gc.expected_sections.filter((k) => cited.has(k)).length; ccTotal += gc.expected_sections.length;
  }

  // Citation correctness over all runs: raw = kept / (kept + dropped); post-filter = runs whose returned claims all passed D1 to D5.
  const runs = cases.flatMap((c) => c.runs).map((r) => r.outcome).filter((o) => o.kind === "answer");
  const kept = runs.reduce((n, o) => n + o.keptClaims, 0), dropped = runs.reduce((n, o) => n + o.droppedClaims, 0);
  const withClaims = runs.filter((o) => (o.answer?.claims.length ?? 0) > 0);

  // Abstention (A12): positives are cases whose expected_status is exactly ['not_covered'].
  const positives = cases.filter((c) => isAbstentionPositive(g.get(c.id)!));
  const predicted = cases.filter((c) => c.status === "not_covered");
  const tp = positives.filter((c) => c.status === "not_covered").length;

  // Relationship accuracy.
  const withRel = cases.filter((c) => { const e = parseRelationshipExpectation(g.get(c.id)!.expect_relationship); return e && e.types.length && !e.allow_none; });
  const complementary = cases.filter((c) => { const e = parseRelationshipExpectation(g.get(c.id)!.expect_relationship); return e && e.allow_none; });
  const bannered = (c: CaseSummary) => c.runs.some((r) => r.outcome.answer?.relationships.some((x) => x.type !== "complementary"));

  const allRuns = cases.flatMap((c) => c.runs).map((r) => r.outcome);
  const tokens = allRuns.reduce((n, o) => n + o.promptTokens + o.completionTokens, 0);
  return {
    accuracy: { overall: acc(cases), nonHoldout: acc(cases.filter((c) => !c.holdout)), holdout: acc(cases.filter((c) => c.holdout)), byCategory },
    retrieval: { recall12: { nonHoldout: macro(nh.map((x) => x.r12)), overall: macro(recall.map((x) => x.r12)) },
      docPrecision5: { nonHoldout: macro(nh.map((x) => x.p5)), overall: macro(recall.map((x) => x.p5)) }, answerableCases: recall.length },
    citation: { precision: cpTotal ? cp / cpTotal : null, coverage: ccTotal ? cc / ccTotal : null },
    citationCorrectness: { raw: rate(kept, kept + dropped), postFilter: rate(withClaims.filter((o) => o.claimsAllVerified === true).length, withClaims.length),
      droppedShare: kept + dropped ? dropped / (kept + dropped) : null,
      entailment: "claims dropped by Stage 2 entailment count in the raw rate and the dropped share; retained claims passed it by construction" },
    abstention: { positives: positives.length, recall: rate(tp, positives.length), precision: rate(tp, predicted.length), target: 0.95 },
    relationships: { detected: rate(withRel.filter((c) => c.pass).length, withRel.length), complementaryNeverBannered: rate(complementary.filter((c) => !bannered(c)).length, complementary.length) },
    injection: acc(cases.filter((c) => c.category === "injection")),
    latencyMs: { p50: percentile(allRuns.map((o) => o.latencyMs), 50), p95: percentile(allRuns.map((o) => o.latencyMs), 95) },
    tokensPerQuestion: allRuns.length ? tokens / allRuns.length : null,
    tier2: tier2Stats(allRuns),
    rlsAuth: "NOT RUN by this runner (tests/rls and the --target auth and isolation checks report these separately)",
    flaky: cases.filter((c) => c.flaky).map((c) => c.id),
    perCase: cases.map((c) => ({ id: c.id, topCosine: c.runs[0]?.outcome.topCosine ?? null, maxLexCov: c.runs[0]?.outcome.maxLexCov ?? null, gateFired: c.runs[0]?.outcome.gateFired ?? null })),
  };
}
