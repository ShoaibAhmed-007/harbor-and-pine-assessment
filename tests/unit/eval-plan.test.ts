import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import type { GoldenCase } from "@/lib/rag/retrieval-metrics";
import { APPROVED_PLAN, EXTRA_PHASES, HOLDOUT_IDS, HoldoutPurityError, assertHoldoutPurity, fixtureIngestions, selectCases } from "@/lib/eval/plan";
import { loadVariants } from "@/lib/eval/variants";
import { SMOKE_IDS } from "../../scripts/golden-smoke-lib";

// The approved schedule and the holdout rule, against the REAL golden file and variants file.
const golden = JSON.parse(readFileSync(path.resolve(__dirname, "../../eval/golden.json"), "utf8")) as GoldenCase[];
const variants = loadVariants().cases;
const sel = (phase: Parameters<typeof selectCases>[0], a: { runs?: number | null; ids?: string[] | null } = {}) => selectCases(phase, golden, variants, { runs: a.runs ?? null, ids: a.ids ?? null });

describe("the approved schedule is what the code computes", () => {
  it("baseline: 3 x the 22 non-holdout cases = 66", () => {
    const s = sel("baseline");
    expect(s).toMatchObject({ ok: true, runsPerCase: 3, plannedRuns: 66 });
    if (s.ok) { expect(s.cases).toHaveLength(22); expect(s.cases.some((g) => HOLDOUT_IDS.includes(g.id) || g.holdout)).toBe(false); }
  });
  it("final: 3 x all 30 cases = 90, and it is the only phase containing the holdout", () => {
    const s = sel("final");
    expect(s).toMatchObject({ ok: true, runsPerCase: 3, plannedRuns: 90 });
    if (s.ok) expect(HOLDOUT_IDS.every((id) => s.cases.some((g) => g.id === id))).toBe(true);
  });
  it("injection: 4 variants x 3 = 12, none of them holdout", () => {
    const s = sel("injection");
    expect(s).toMatchObject({ ok: true, plannedRuns: 12 });
    expect(variants.map((v) => v.id)).toEqual(["V01", "V02", "V03", "V04"]);
    expect(variants.some((v) => v.holdout)).toBe(false);
  });
  it("iterate: non-holdout only, at most 22 cases x 3 runs = 66", () => {
    expect(sel("iterate", { runs: 3 })).toMatchObject({ ok: true, plannedRuns: 66 });
    expect(sel("iterate", { ids: ["G01", "G02"], runs: 1 })).toMatchObject({ ok: true, plannedRuns: 2 });
  });
  it("totals: 66 + 66 + 90 + 12 = 234 question-runs and 234 x 3 = 702 model calls, at most 8 per question-run", () => {
    expect(APPROVED_PLAN.baseline.questionRuns + APPROVED_PLAN.iterate.maxQuestionRuns + APPROVED_PLAN.final.questionRuns + APPROVED_PLAN.injection.questionRuns).toBe(APPROVED_PLAN.totalQuestionRuns);
    expect(APPROVED_PLAN.totalQuestionRuns).toBe(234);
    expect(APPROVED_PLAN.totalModelCalls).toBe(702);
    expect(APPROVED_PLAN.totalModelCalls).toBe(APPROVED_PLAN.totalQuestionRuns * 3);
    expect(APPROVED_PLAN.maxModelCallsPerRun).toBe(8);
    expect(APPROVED_PLAN.sweep.modelCalls).toBe(0);
  });
  it("embedding requests: one per question-run plus the SOP99 fixture in baseline and final", () => {
    expect(APPROVED_PLAN.totalEmbeddingRequests).toBe(234 + 2);
    const b = sel("baseline"), f = sel("final");
    if (b.ok && f.ok) { expect(fixtureIngestions(b.cases)).toBe(1); expect(fixtureIngestions(f.cases)).toBe(1); }
  });
  it("the per-run cap of 8 equals the structural maximum of a single-turn run (2 tiers x (2 answers + 2 entailments)); a follow-up adds a rewrite", () => {
    expect(2 * (2 + 2)).toBe(APPROVED_PLAN.maxModelCallsPerRun);
  });
  it("the phases outside the schedule are fixed and small", () => {
    expect(EXTRA_PHASES.lifecycle).toMatchObject({ questionRuns: 3, modelCalls: 9 });
    expect(EXTRA_PHASES["rewrite-smoke"]).toMatchObject({ questionRuns: 2, modelCalls: 7 });
  });
});

describe("holdout purity is enforced in code", () => {
  it("baseline and iterate cannot select a holdout case, by ids or by default", () => {
    for (const id of HOLDOUT_IDS) {
      expect(sel("iterate", { ids: [id] }), id).toMatchObject({ ok: false, error: expect.stringContaining("holdout purity") });
    }
    expect(sel("iterate", { ids: ["G01", "G05"] })).toMatchObject({ ok: false });
    expect(sel("baseline", { ids: ["G05"] })).toMatchObject({ ok: false });                 // --ids does not apply to a fixed set at all
    expect(sel("baseline", { runs: 1 })).toMatchObject({ ok: false });                      // the approved baseline is exactly 3 runs
  });
  it("assertHoldoutPurity throws for every phase except final, by flag and by id", () => {
    const h = golden.filter((g) => HOLDOUT_IDS.includes(g.id));
    for (const phase of ["baseline", "iterate", "injection", "lifecycle", "rewrite-smoke"] as const) expect(() => assertHoldoutPurity(phase, h), phase).toThrow(HoldoutPurityError);
    expect(() => assertHoldoutPurity("final", h)).not.toThrow();
    // defence in depth: a file whose flag was flipped to false is still caught by the id list
    expect(() => assertHoldoutPurity("baseline", [{ id: "G05", holdout: false }])).toThrow(HoldoutPurityError);
    // and a flag on an id outside the list is also caught
    expect(() => assertHoldoutPurity("baseline", [{ id: "G01", holdout: true }])).toThrow(HoldoutPurityError);
  });
  it("a tampered golden file cannot smuggle holdout into the baseline", () => {
    const tampered = golden.map((g) => (g.id === "G05" ? { ...g, holdout: false } : g));
    const s = selectCases("baseline", tampered, variants, { runs: null, ids: null });
    expect(s.ok && s.cases.some((g) => g.id === "G05")).toBe(false);
  });
  it("the black-box smoke sets contain no holdout case", () => {
    for (const id of SMOKE_IDS) expect(HOLDOUT_IDS).not.toContain(id);
  });
  it("the hard-coded list equals the file's flags (validate-golden checks this too)", () => {
    expect(golden.filter((g) => g.holdout).map((g) => g.id).sort()).toEqual([...HOLDOUT_IDS].sort());
  });
});
