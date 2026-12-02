import type { GoldenCase } from "@/lib/rag/retrieval-metrics";
import type { EvaluationRun } from "./runner";
import { HOLDOUT_IDS, isHoldout } from "./plan";

// E5 / A12 "Threshold tuning": an OFFLINE sweep of RETRIEVAL_MIN_SIM over 0.15 to 0.40 in steps of 0.05 (RETRIEVAL_ABSTAIN_MAX_LEXCOV kept),
// computed from the per-case top cosine and max lex_cov that a baseline (or iteration) run logged. It makes no model, embedding or
// database call and refuses any input that contains a holdout case, so the holdout can never inform the choice.
//
// The gate decision depends only on (top cosine, max lex_cov), so for a threshold m it is known exactly whether the gate would have
// stopped a case. What a baseline run cannot tell is what the MODEL would have answered for a case the gate stopped at the baseline
// threshold but would not stop at m: those are reported as UNKNOWN, and recall is given as a lower bound (unknown counted as missed)
// and an upper bound (unknown counted as abstained). Choosing from the lower bound is the safe reading; changing the threshold then needs
// an iteration run to observe the unknown cases.
export const SWEEP_GRID = [0.15, 0.2, 0.25, 0.3, 0.35, 0.4] as const;
export const TIER2_BANDS = [0.35, 0.45, 0.55] as const;
export const ABSTENTION_RECALL_TARGET = 0.95;

export class SweepInputError extends Error { constructor(m: string) { super(m); this.name = "SweepInputError"; } }

export interface SweepRow {
  minSim: number; gateStops: number; positives: number; abstainedSure: number; abstainedUnknown: number;
  recallLower: number | null; recallUpper: number | null; answerablePassing: number; answerableLost: number; lostIds: string[]; reaches: boolean;
}
export interface BandRow { band: number; abstentionPositivesBelow: number; answerableBelow: number }
export interface SweepResult {
  inputPhase: string; cases: number; baselineMinSim: number; abstainMaxLexCov: number; rows: SweepRow[]; recommended: number | null; bands: BandRow[]; notes: string[];
}

const isAbstentionPositive = (g: GoldenCase) => g.expected_status.length === 1 && g.expected_status[0] === "not_covered";

export function sweepThresholds(run: EvaluationRun, golden: GoldenCase[], o: { baselineMinSim: number; abstainMaxLexCov: number; allowScripted?: boolean }): SweepResult {
  const phase = run.meta.phase ?? "";
  if (phase !== "baseline" && phase !== "iterate") throw new SweepInputError(`the sweep reads baseline or iteration results only (this run is phase "${phase || "unknown"}")`);
  if (run.meta.provenance !== "real" && !o.allowScripted) throw new SweepInputError("the sweep reads REAL results; this run is scripted output");
  const byId = new Map(golden.map((g) => [g.id, g]));
  const holdoutInRun = run.cases.filter((c) => c.holdout || HOLDOUT_IDS.includes(c.id) || (byId.get(c.id) && isHoldout(byId.get(c.id)!))).map((c) => c.id);
  if (holdoutInRun.length) throw new SweepInputError(`holdout purity: the input contains holdout case(s) ${holdoutInRun.join(", ")}; the sweep refuses it`);
  if (run.meta.incomplete) throw new SweepInputError("the input run is incomplete (stopped by a hard limit); sweep a completed run");
  const cases = run.cases.map((c) => {
    const g = byId.get(c.id);
    if (!g) throw new SweepInputError(`unknown case ${c.id}`);
    const out = c.runs[0]?.outcome;
    return { id: c.id, g, pass: c.pass, status: c.status, topCosine: out?.topCosine ?? null, maxLexCov: out?.maxLexCov ?? 0, baselineFired: out?.gateFired === true, usable: out?.kind === "answer" || out?.gateFired === true };
  });
  const stops = (c: { topCosine: number | null; maxLexCov: number }, m: number) => (c.topCosine === null || c.topCosine < m) && c.maxLexCov <= o.abstainMaxLexCov;
  const positives = cases.filter((c) => isAbstentionPositive(c.g));
  const answerable = cases.filter((c) => !isAbstentionPositive(c.g) && c.pass);
  const rows: SweepRow[] = SWEEP_GRID.map((m) => {
    let sure = 0, unknown = 0;
    for (const c of positives) {
      if (stops(c, m)) sure++;
      else if (c.baselineFired) unknown++;                          // the baseline gate stopped it; at m the model would have to answer: unobserved
      else if (c.status === "not_covered") sure++;
    }
    const lost = answerable.filter((c) => stops(c, m));
    const lower = positives.length ? sure / positives.length : null, upper = positives.length ? (sure + unknown) / positives.length : null;
    return { minSim: m, gateStops: cases.filter((c) => stops(c, m)).length, positives: positives.length, abstainedSure: sure, abstainedUnknown: unknown, recallLower: lower, recallUpper: upper,
      answerablePassing: answerable.length, answerableLost: lost.length, lostIds: lost.map((c) => c.id), reaches: lower !== null && lower >= ABSTENTION_RECALL_TARGET && lost.length === 0 };
  });
  const recommended = rows.find((r) => r.reaches)?.minSim ?? null;     // the most permissive (lowest) value that reaches the target without losing a passing case
  const bands: BandRow[] = TIER2_BANDS.map((b) => ({ band: b,
    abstentionPositivesBelow: positives.filter((c) => c.topCosine !== null && c.topCosine < b).length, answerableBelow: answerable.filter((c) => c.topCosine !== null && c.topCosine < b).length }));
  const notes = [
    `Input: ${cases.length} non-holdout cases from a ${phase} run; ${positives.length} abstention positives (expected_status exactly ["not_covered"]), ${answerable.length} passing answerable cases.`,
    `Baseline threshold in that run: ${o.baselineMinSim}. Cases the gate stopped at that threshold but not at a lower one are UNKNOWN (the model never saw them).`,
    "Small sample: this is a check on 22 cases, not a basis for a tight threshold. The holdout is not used and is evaluated once, in the final phase.",
    "Tier 2 band table is descriptive only: it counts cases whose top cosine is below each band (eligible for trigger (b) if the model abstained). It says nothing about outcomes; that needs model runs.",
  ];
  return { inputPhase: phase, cases: cases.length, baselineMinSim: o.baselineMinSim, abstainMaxLexCov: o.abstainMaxLexCov, rows, recommended, bands, notes };
}

const f = (x: number | null) => (x === null ? "n/a" : x.toFixed(3));
export function renderSweep(r: SweepResult): string {
  const L = ["# Threshold sweep (offline, no model calls)", "", ...r.notes.map((n) => `- ${n}`), "",
    `Target: abstention recall >= ${ABSTENTION_RECALL_TARGET * 100}% (lower bound) without losing a passing answerable case. RETRIEVAL_ABSTAIN_MAX_LEXCOV kept at ${r.abstainMaxLexCov}.`, "",
    "| RETRIEVAL_MIN_SIM | Gate stops | Abstained (sure) | Unknown | Recall lower | Recall upper | Passing answerable lost | Reaches target |", "| --- | --- | --- | --- | --- | --- | --- | --- |",
    ...r.rows.map((x) => `| ${x.minSim.toFixed(2)} | ${x.gateStops} | ${x.abstainedSure}/${x.positives} | ${x.abstainedUnknown} | ${f(x.recallLower)} | ${f(x.recallUpper)} | ${x.answerableLost}/${x.answerablePassing}${x.lostIds.length ? ` (${x.lostIds.join(", ")})` : ""} | ${x.reaches ? "yes" : "no"} |`),
    "", r.recommended === null ? "**No value on the grid reaches the target by the lower bound without losing a passing answerable case.** Do not change the threshold on this evidence; consider an iteration run." : `**Most permissive value reaching the target: ${r.recommended.toFixed(2)}.** Changing the threshold needs an iteration run to observe the unknown cases.`,
    "", "## TIER2_BAND_MAX_SIM (descriptive)", "", "| Band | Abstention positives with top cosine below | Passing answerable cases with top cosine below |", "| --- | --- | --- |",
    ...r.bands.map((b) => `| ${b.band.toFixed(2)} | ${b.abstentionPositivesBelow} | ${b.answerableBelow} |`), ""];
  return L.join("\n");
}
