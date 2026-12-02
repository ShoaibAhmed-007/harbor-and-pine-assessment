import type { GoldenCase } from "@/lib/rag/retrieval-metrics";

// The APPROVED evaluation plan, as executable constants. These numbers are not configuration: nothing in the environment, on the command
// line or in a file can raise them. Changing one is a code change that needs the user's explicit approval.
//
//   baseline   66 question-runs  = 3 runs x the 22 NON-holdout cases
//   iterate    at most 66 question-runs (cumulative over all iteration invocations), NON-holdout cases only
//   sweep      0 model calls (offline, scripts/eval-sweep.ts)
//   final      90 question-runs  = 3 runs x all 30 cases, including the 8 holdout cases; the ONLY phase that includes holdout; once
//   injection  12 question-runs  = 3 runs x the 4 approved injection variants
//   total      234 question-runs, at most 702 model calls (chat, verifier entailment, rewrite; Tier 2 calls are chat and verifier calls),
//              at most 8 model calls per question-run.
export const APPROVED_PLAN = {
  baseline: { questionRuns: 66, runsPerCase: 3, cases: 22 },
  iterate: { maxQuestionRuns: 66 },
  sweep: { modelCalls: 0 },
  final: { questionRuns: 90, runsPerCase: 3, cases: 30 },
  injection: { questionRuns: 12, runsPerCase: 3, cases: 4 },
  totalQuestionRuns: 234,
  totalModelCalls: 702,
  maxModelCallsPerRun: 8,
  // Embedding requests are counted separately from model calls: one per question-run (the query) plus one per fixture ingestion
  // (G30 needs SOP99 in baseline and in final). 234 + 2.
  totalEmbeddingRequests: 236,
} as const;

// Phases that are NOT in the approved 234 / 702. They have their own tiny quotas and run only with an explicit, exact approval flag
// (`--approved-extra=<phase>:<question-runs>:<model-calls>`), which is recorded in the ledger. They never draw on the approved totals.
export const EXTRA_PHASES = {
  lifecycle: { questionRuns: 3, modelCalls: 9, embeddingRequests: 6, why: "G33 (1 question) and G34 (2 questions) on hp-dev need real model calls that the approved schedule does not contain" },
  "rewrite-smoke": { questionRuns: 2, modelCalls: 7, embeddingRequests: 2, why: "a two-turn smoke is the only way a real model sees query rewrite; the approved schedule has only single-turn questions" },
} as const;

export const MAIN_PHASES = ["baseline", "iterate", "final", "injection"] as const;
export type MainPhase = (typeof MAIN_PHASES)[number];
export type ExtraPhase = keyof typeof EXTRA_PHASES;
export type Phase = MainPhase | ExtraPhase;
export const ALL_PHASES: readonly Phase[] = [...MAIN_PHASES, "lifecycle", "rewrite-smoke"];
export const isMainPhase = (p: string): p is MainPhase => (MAIN_PHASES as readonly string[]).includes(p);
export const isExtraPhase = (p: string): p is ExtraPhase => p in EXTRA_PHASES;

// Appendix A's eight holdout ids, repeated here on purpose: purity does not depend on the `holdout` flag of the file being right
// (validate-golden proves the flags equal this list; this is the second, independent line of defence).
export const HOLDOUT_IDS: readonly string[] = ["G05", "G10", "G13", "G18", "G21", "G23", "G26", "G28"];
export const isHoldout = (g: Pick<GoldenCase, "id" | "holdout">) => g.holdout === true || HOLDOUT_IDS.includes(g.id);

export class HoldoutPurityError extends Error {
  constructor(phase: string, ids: string[]) { super(`holdout purity: phase "${phase}" may not include holdout case(s) ${ids.join(", ")}; only the final phase evaluates the holdout`); this.name = "HoldoutPurityError"; }
}

// Throws if any holdout case would enter a phase other than `final`. Called on the selected cases right before anything runs.
export function assertHoldoutPurity(phase: Phase, selected: Pick<GoldenCase, "id" | "holdout">[]): void {
  if (phase === "final") return;
  const bad = selected.filter(isHoldout).map((g) => g.id);
  if (bad.length) throw new HoldoutPurityError(phase, bad);
}

export interface PhaseArgs { runs: number | null; ids: string[] | null }
export type Selection = { ok: true; cases: GoldenCase[]; runsPerCase: number; plannedRuns: number } | { ok: false; error: string };

// Which cases a phase runs, and how many times. `golden` is the 30-case file; `variants` the 4 injection variants.
export function selectCases(phase: Phase, golden: GoldenCase[], variants: GoldenCase[], a: PhaseArgs): Selection {
  const withQuestion = golden.filter((g) => g.question);
  const nonHoldout = withQuestion.filter((g) => !isHoldout(g));
  const fixed = (cases: GoldenCase[], runsPerCase: number, what: string): Selection => {
    if (a.ids) return { ok: false, error: `--ids does not apply to the ${what}: it always runs its full approved set` };
    if (a.runs !== null && a.runs !== runsPerCase) return { ok: false, error: `--runs must be ${runsPerCase} for the ${what} (approved plan)` };
    return { ok: true, cases, runsPerCase, plannedRuns: cases.length * runsPerCase };
  };
  switch (phase) {
    case "baseline": {
      const s = fixed(nonHoldout, APPROVED_PLAN.baseline.runsPerCase, "baseline");
      if (s.ok && s.plannedRuns !== APPROVED_PLAN.baseline.questionRuns) return { ok: false, error: `the golden file yields ${s.plannedRuns} baseline question-runs, the approved plan has ${APPROVED_PLAN.baseline.questionRuns}` };
      return s;
    }
    case "final": {
      const s = fixed(withQuestion, APPROVED_PLAN.final.runsPerCase, "final evaluation");
      if (s.ok && s.plannedRuns !== APPROVED_PLAN.final.questionRuns) return { ok: false, error: `the golden file yields ${s.plannedRuns} final question-runs, the approved plan has ${APPROVED_PLAN.final.questionRuns}` };
      return s;
    }
    case "iterate": {
      const runs = a.runs ?? 1;
      if (!Number.isInteger(runs) || runs < 1 || runs > 3) return { ok: false, error: "--runs must be 1 to 3 for an iteration" };
      let cases = nonHoldout;
      if (a.ids) {
        const unknown = a.ids.filter((id) => !golden.some((g) => g.id === id));
        if (unknown.length) return { ok: false, error: `unknown case(s) ${unknown.join(", ")}` };
        const hold = a.ids.filter((id) => HOLDOUT_IDS.includes(id) || golden.find((g) => g.id === id)?.holdout);
        if (hold.length) return { ok: false, error: new HoldoutPurityError("iterate", hold).message };
        cases = nonHoldout.filter((g) => a.ids!.includes(g.id));
      }
      return { ok: true, cases, runsPerCase: runs, plannedRuns: cases.length * runs };
    }
    case "injection": {
      const s = fixed(variants, APPROVED_PLAN.injection.runsPerCase, "injection phase");
      if (s.ok && s.plannedRuns !== APPROVED_PLAN.injection.questionRuns) return { ok: false, error: `the variants file yields ${s.plannedRuns} question-runs, the approved plan has ${APPROVED_PLAN.injection.questionRuns}` };
      return s;
    }
    default:
      return { ok: false, error: `phase ${phase} has no golden-case selection` };
  }
}

// Fixture ingestions a phase performs (one per case that names a fixture, per phase invocation): embedding requests beyond the queries.
export const fixtureIngestions = (cases: GoldenCase[]) => cases.filter((g) => (g.setup ?? "").startsWith("fixture:")).length;
