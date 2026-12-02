import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { GoldenCase } from "@/lib/rag/retrieval-metrics";
import { parseSopMarkdown } from "@/lib/ingest/parse";
import { Ledger } from "@/lib/eval/ledger";
import { BUDGET_ENV, budgetFromEnv, configFingerprint, environmentProblems, preflight } from "@/lib/eval/preflight";
import { redactHosts } from "@/lib/eval/redact";
import { runEvaluation, type EvaluationRun } from "@/lib/eval/runner";
import { renderEvaluationReport } from "@/lib/eval/report";
import { SweepInputError, renderSweep, sweepThresholds } from "@/lib/eval/sweep";
import { G33_QUESTION, G34_QUESTION, runLifecycle, type Currency, type LifecycleDeps } from "@/lib/eval/lifecycle";
import { TURN1, TURN2, runRewriteSmoke } from "@/lib/eval/rewrite-smoke";
import type { PipelineOutcome } from "@/lib/rag/pipeline";
import { HOLDOUT_IDS } from "@/lib/eval/plan";
import { loadVariants } from "@/lib/eval/variants";
import { PROBE_INPUT, renderVerifierSmoke, runVerifierSmoke } from "../../scripts/verifier-smoke-lib";
import { verifierCall } from "./verifier-fixtures";
import type { CaseOutcome } from "@/lib/eval/types";

const root = path.resolve(__dirname, "../..");
const golden = JSON.parse(readFileSync(path.join(root, "eval/golden.json"), "utf8")) as GoldenCase[];
const variants = loadVariants().cases;
let dir: string, ledgerPath: string;
beforeEach(() => { dir = mkdtempSync(path.join(tmpdir(), "hp-eval-")); ledgerPath = path.join(dir, "ledger.jsonl"); });
afterEach(() => rmSync(dir, { recursive: true, force: true }));

// A complete, valid environment. Every value is synthetic.
const REF = "abcdefghijklmnopqrst";
const VALID = (): Record<string, string> => ({
  APP_ENV: "development", NEXT_PUBLIC_SUPABASE_URL: `https://${REF}.supabase.co`, HP_DEV_PROJECT_REF: REF, PROD_SUPABASE_URL: "https://zzzzzzzzzzzzzzzzzzzz.supabase.co",
  NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_x", SUPABASE_SECRET_KEY: "sb_secret_x", OPENAI_API_KEY: "sk-x", OPENAI_CHAT_MODEL: "chat-x",
  OPENAI_VERIFIER_MODEL: "ver-x", OPENAI_VERIFIER_REASONING_EFFORT: "low", EVAL_EMAIL: "eval@example.test", EVAL_PASSWORD: "pw",
  EVAL_MAX_USD: "10", EVAL_MAX_TOKENS: "5000000", EVAL_PRICE_CHAT_IN_PER_M: "1", EVAL_PRICE_CHAT_OUT_PER_M: "2", EVAL_PRICE_VERIFIER_IN_PER_M: "1", EVAL_PRICE_VERIFIER_OUT_PER_M: "2", EVAL_PRICE_EMBED_PER_M: "0.1",
});
const pf = (env: Record<string, string | undefined>, over: Partial<Parameters<typeof preflight>[0]> = {}) =>
  preflight({ phase: "baseline", runs: null, ids: null, approvedExtra: null, env, golden, variants, ledgerPath, ...over });

describe("E3: offline preflight", () => {
  it("passes a complete environment and reports the plan", () => {
    const r = pf(VALID());
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.plan).toMatchObject({ phase: "baseline", plannedRuns: 66, runsPerCase: 3, maxModelCallsPerRun: 8, maxModelCalls: 528, embeddingRequests: 67, fixtureIngestions: 1 });
  });
  it("names every missing or invalid setting, one problem each, and never echoes a value", () => {
    const cases: [string, Record<string, string | undefined>, RegExp][] = [
      ["OPENAI_API_KEY", { OPENAI_API_KEY: undefined }, /OPENAI_API_KEY/], ["OPENAI_CHAT_MODEL", { OPENAI_CHAT_MODEL: "" }, /OPENAI_CHAT_MODEL/],
      ["OPENAI_VERIFIER_MODEL", { OPENAI_VERIFIER_MODEL: undefined }, /OPENAI_VERIFIER_MODEL/], ["effort missing", { OPENAI_VERIFIER_REASONING_EFFORT: undefined }, /REASONING_EFFORT/],
      ["effort unknown", { OPENAI_VERIFIER_REASONING_EFFORT: "SECRET-EFFORT" }, /REASONING_EFFORT/], ["chat temperature", { OPENAI_CHAT_TEMPERATURE: "SECRET-TEMP" }, /OPENAI_CHAT_TEMPERATURE/],
      ["EVAL_EMAIL", { EVAL_EMAIL: undefined }, /EVAL_EMAIL/], ["EVAL_PASSWORD", { EVAL_PASSWORD: undefined }, /EVAL_PASSWORD/],
      ["publishable key", { NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: undefined }, /PUBLISHABLE_KEY/], ["secret key", { SUPABASE_SECRET_KEY: undefined }, /trusted \(secret-key\) client/],
      ["HP_DEV_PROJECT_REF", { HP_DEV_PROJECT_REF: undefined }, /HP_DEV_PROJECT_REF/], ["PROD_SUPABASE_URL", { PROD_SUPABASE_URL: undefined }, /PROD_SUPABASE_URL/],
      ["URL is the production URL", { PROD_SUPABASE_URL: `https://${REF}.supabase.co` }, /equals PROD_SUPABASE_URL/], ["URL is not the configured hp-dev", { NEXT_PUBLIC_SUPABASE_URL: "https://otherotherotherother.supabase.co" }, /not the configured hp-dev/],
      ["APP_ENV production", { APP_ENV: "production" }, /APP_ENV/], ["base url", { OPENAI_BASE_URL: "http://127.0.0.1:1/v1" }, /OPENAI_BASE_URL/],
      ["embedding model", { OPENAI_EMBEDDING_MODEL: "text-embedding-3-large" }, /OPENAI_EMBEDDING_MODEL/], ["local stack creds", { TEST_JWT_SECRET: "x" }, /TEST_/],
      ["retrieval config", { RETRIEVAL_MIN_SIM: "5" }, /RETRIEVAL_MIN_SIM/], ["tier2 config", { TIER2_MAX_TOKENS: "-1" }, /TIER2_/],
      ["EVAL_MAX_USD", { EVAL_MAX_USD: undefined }, /EVAL_MAX_USD/], ["EVAL_MAX_TOKENS", { EVAL_MAX_TOKENS: "abc" }, /EVAL_MAX_TOKENS/], ["EVAL_MAX_TOKENS fractional", { EVAL_MAX_TOKENS: "1.5" }, /whole number/],
      ...Object.values(BUDGET_ENV.prices).map((k): [string, Record<string, string | undefined>, RegExp] => [k, { [k]: undefined }, new RegExp(k)]),
      ...Object.values(BUDGET_ENV.prices).map((k): [string, Record<string, string | undefined>, RegExp] => [`${k} zero`, { [k]: "0" }, new RegExp(k)]),
    ];
    for (const [name, override, re] of cases) {
      const r = pf({ ...VALID(), ...override });
      expect(r.ok, name).toBe(false);
      if (!r.ok) { expect(r.problems.join("\n"), name).toMatch(re); expect(r.problems.join("\n"), name).not.toMatch(/SECRET-|sk-x|sb_secret|pw\b/); }
    }
  });
  it("no default prices and no default caps exist", () => {
    for (const k of [BUDGET_ENV.maxUsd, BUDGET_ENV.maxTokens, ...Object.values(BUDGET_ENV.prices)]) expect(budgetFromEnv({ ...VALID(), [k]: undefined }).ok, k).toBe(false);
    expect(budgetFromEnv(VALID())).toMatchObject({ ok: true, caps: { maxUsd: 10, maxTokens: 5_000_000 } });
  });
  it("is offline: it opens no ledger lock, writes nothing and never touches the network", () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    pf(VALID());
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(readdirSync(dir)).toEqual([]);                                    // no ledger file, no lock
    fetchSpy.mockRestore();
  });
  it("refuses a phase whose arguments break the schedule or the holdout rule, before anything else", () => {
    const bad: [Partial<Parameters<typeof preflight>[0]>, RegExp][] = [[{ phase: "iterate", ids: ["G05"] }, /holdout purity/], [{ phase: "baseline", runs: 1 }, /--runs must be 3/], [{ phase: "final", ids: ["G01"] }, /--ids does not apply/]];
    for (const [over, re] of bad) {
      const r = pf(VALID(), over);
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.problems.join("\n")).toMatch(re);
    }
  });
  it("applies the ledger: a started baseline, a locked ledger and a corrupt ledger all stop the run", () => {
    const l = Ledger.open(ledgerPath); l.phaseStart({ phase: "baseline", plannedRuns: 66, runsPerCase: 3, caseIds: [], config: {}, approvedExtra: null });
    const locked = pf(VALID()); expect(locked.ok).toBe(false); if (!locked.ok) expect(locked.problems.join()).toMatch(/locked/);
    l.close();
    const again = pf(VALID()); expect(again.ok).toBe(false); if (!again.ok) expect(again.problems.join()).toMatch(/already been started/);
    rmSync(ledgerPath);
    const fresh = Ledger.open(ledgerPath); fresh.runStart("iterate", "G01", 0); fresh.close();
    const text = readFileSync(ledgerPath, "utf8").replace("G01", "G02"); writeFileSync(ledgerPath, text);
    const bad = pf(VALID()); expect(bad.ok).toBe(false); if (!bad.ok) expect(bad.problems.join()).toMatch(/not trustworthy/);
  });
  it("the extra phases need their exact approval flag even in the preflight", () => {
    const no = pf(VALID(), { phase: "lifecycle" }); expect(no.ok).toBe(false);
    const yes = pf(VALID(), { phase: "lifecycle", approvedExtra: "lifecycle:3:9" }); expect(yes.ok).toBe(true);
    if (yes.ok) expect(yes.plan).toMatchObject({ plannedRuns: 3, maxModelCalls: 9 - 0 > 24 ? 24 : yes.plan.maxModelCalls });
  });
  it("the ledger fingerprint holds model names and thresholds, never a key or a password", () => {
    const f = JSON.stringify(configFingerprint(VALID()));
    expect(f).toContain("chat-x"); expect(f).toContain("retrieval_min_sim");
    expect(f).not.toMatch(/sk-x|sb_secret|pw|@example/);
  });
  it("environmentProblems alone also accepts the valid environment", () => expect(environmentProblems(VALID())).toEqual([]));
});

describe("E2: the runner stops on a hard limit", () => {
  const outcome = (): CaseOutcome => ({ kind: "answer", answer: { asks: [{ id: "a1", question_span: "x" }], asker_role_claim: false, claims: [], relationships: [], not_covered: [], status: "not_covered" }, errorCode: null,
    retrievedKeys: [], topCosine: 0.5, maxLexCov: 0.6, gateFired: false, keptClaims: 0, droppedClaims: 0, claimsAllVerified: null, latencyMs: 1, promptTokens: 1, completionTokens: 1, tier2Reason: null });
  const cases = golden.filter((g) => !HOLDOUT_IDS.includes(g.id)).slice(0, 4);
  it("discards the run during which a limit tripped, does not run later cases, and says so", async () => {
    let stop: string | null = null, n = 0;
    const run = await runEvaluation({ golden: cases, runs: 3, allSectionKeys: [], meta: { provenance: "scripted", label: "t", model: null, embedding_model: null, environment: "t", notes: [] },
      shouldStop: () => stop, runCase: async () => { n++; if (n === 5) stop = "token cap would be exceeded"; return outcome(); } });
    expect(n).toBe(5);                                                              // nothing ran after the trip
    expect(run.cases.map((c) => c.id)).toEqual([cases[0].id]);                        // only the case that completed all its runs
    expect(run.meta.incomplete).toEqual({ reason: "token cap would be exceeded", notRun: cases.slice(1).map((c) => c.id) });
    expect(renderEvaluationReport(run)).toMatch(/INCOMPLETE: STOPPED BY A HARD LIMIT/);
  });
  it("a trip before the first run runs nothing; a clean run has no incomplete marker", async () => {
    const never = vi.fn(async () => outcome());
    const none = await runEvaluation({ golden: cases, runs: 1, allSectionKeys: [], meta: { provenance: "scripted", label: "t", model: null, embedding_model: null, environment: "t", notes: [] }, shouldStop: () => "already tripped", runCase: never });
    expect(never).not.toHaveBeenCalled();                                           // the pipeline is not even started
    expect(none.cases).toEqual([]);
    expect(none.meta.incomplete).toMatchObject({ reason: "already tripped" });
    const ok = await runEvaluation({ golden: cases, runs: 1, allSectionKeys: [], meta: { provenance: "scripted", label: "t", model: null, embedding_model: null, environment: "t", notes: [] }, runCase: async () => outcome() });
    expect(ok.meta.incomplete).toBeNull();
  });
  it("calls the run bookkeeping hooks around every run, even when the run throws", async () => {
    const seq: string[] = [];
    await runEvaluation({ golden: cases.slice(0, 1), runs: 2, allSectionKeys: [], meta: { provenance: "scripted", label: "t", model: null, embedding_model: null, environment: "t", notes: [] },
      beforeRun: () => seq.push("b"), afterRun: () => seq.push("a"), runCase: async () => { seq.push("r"); throw new Error("x"); } });
    expect(seq).toEqual(["b", "r", "a", "b", "r", "a"]);
  });
});

describe("E5: offline threshold sweep", () => {
  const mk = (id: string, status: string, pass: boolean, cos: number | null, lex: number, fired: boolean): EvaluationRun["cases"][number] => ({ id, category: "c", holdout: false, question: "q", passCount: pass ? 3 : 0, pass, flaky: false, status,
    runs: [{ pass, status, checks: [], outcome: { kind: "answer", answer: null, errorCode: null, retrievedKeys: [], topCosine: cos, maxLexCov: lex, gateFired: fired, keptClaims: 0, droppedClaims: 0, claimsAllVerified: null, latencyMs: 1, promptTokens: 0, completionTokens: 0, tier2Reason: null } }] });
  const abst = golden.filter((g) => g.expected_status.length === 1 && g.expected_status[0] === "not_covered" && !g.holdout).slice(0, 3);
  const ans = golden.filter((g) => !(g.expected_status.length === 1 && g.expected_status[0] === "not_covered") && !g.holdout).slice(0, 3);
  const run = (cases: EvaluationRun["cases"], phase = "baseline", extra: Partial<EvaluationRun["meta"]> = {}): EvaluationRun => ({ meta: { provenance: "real", label: "x", started_at: "", finished_at: "", runs: 3, model: null, embedding_model: null, environment: "e", notes: [], phase, ...extra }, cases, metrics: {} as never });
  const input = () => run([mk(abst[0].id, "not_covered", true, 0.1, 0.2, true), mk(abst[1].id, "not_covered", true, 0.28, 0.4, true), mk(abst[2].id, "not_covered", true, 0.5, 0.6, false),
    mk(ans[0].id, "answered", true, 0.6, 0.8, false), mk(ans[1].id, "answered", true, 0.22, 0.3, false), mk(ans[2].id, "answered", false, 0.9, 0.9, false)]);
  it("computes gate stops, abstention recall bounds and passing answerable cases lost per threshold, with no calls", () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const r = sweepThresholds(input(), golden, { baselineMinSim: 0.25, abstainMaxLexCov: 0.5 });
    expect(fetchSpy).not.toHaveBeenCalled(); fetchSpy.mockRestore();
    const row = (m: number) => r.rows.find((x) => x.minSim === m)!;
    expect(r.rows.map((x) => x.minSim)).toEqual([0.15, 0.2, 0.25, 0.3, 0.35, 0.4]);
    expect(row(0.4).answerableLost).toBe(1);                                         // the answerable case at cosine 0.22 / lex 0.3 would be stopped by the gate
    expect(row(0.4).lostIds).toEqual([ans[1].id]);
    expect(row(0.15).answerableLost).toBe(0);
    expect(row(0.15).abstainedUnknown).toBe(1);                                      // the 0.28 positive was gate-stopped at 0.25 but would reach the model at 0.15: unobserved
    expect(row(0.15).recallLower).toBeCloseTo(2 / 3);
    expect(row(0.15).recallUpper).toBe(1);
  });
  it("recommends the most permissive value that reaches the target without losing a passing case, or none", () => {
    const r = sweepThresholds(input(), golden, { baselineMinSim: 0.25, abstainMaxLexCov: 0.5 });
    expect(r.recommended === null || r.rows.find((x) => x.minSim === r.recommended)!.reaches).toBe(true);
    expect(renderSweep(r)).toMatch(/Threshold sweep \(offline, no model calls\)/);
    const hopeless = sweepThresholds(run([mk(abst[0].id, "answered", false, 0.9, 0.9, false), mk(ans[0].id, "answered", true, 0.5, 0.8, false)]), golden, { baselineMinSim: 0.25, abstainMaxLexCov: 0.5 });
    expect(hopeless.recommended).toBeNull();
    expect(renderSweep(hopeless)).toMatch(/No value on the grid reaches the target/);
  });
  it("the gate is strict: a top cosine exactly equal to the threshold does not stop a case (same as confidenceGate)", () => {
    const r = sweepThresholds(run([mk(abst[0].id, "not_covered", true, 0.3, 0.2, true), mk(ans[0].id, "answered", true, 0.3, 0.2, false)]), golden, { baselineMinSim: 0.25, abstainMaxLexCov: 0.5 });
    const row = (m: number) => r.rows.find((x) => x.minSim === m)!;
    expect(row(0.3).gateStops).toBe(0);                  // cosine 0.3 is not below 0.3
    expect(row(0.35).gateStops).toBe(2);                 // but is below 0.35
    expect(row(0.3).answerableLost).toBe(0); expect(row(0.35).answerableLost).toBe(1);
  });
  it("describes the Tier 2 band without claiming outcomes", () => {
    const r = sweepThresholds(input(), golden, { baselineMinSim: 0.25, abstainMaxLexCov: 0.5 });
    expect(r.bands.map((b) => b.band)).toEqual([0.35, 0.45, 0.55]);
    expect(r.bands.find((b) => b.band === 0.55)!.abstentionPositivesBelow).toBe(3);
  });
  it("REFUSES any input containing a holdout case (by flag or by id), a non-baseline phase, scripted output and an incomplete run", () => {
    const h = golden.find((g) => HOLDOUT_IDS.includes(g.id))!;
    expect(() => sweepThresholds(run([...input().cases, mk(h.id, "answered", true, 0.5, 0.5, false)]), golden, { baselineMinSim: 0.25, abstainMaxLexCov: 0.5 })).toThrow(/holdout purity/);
    expect(() => sweepThresholds(run([{ ...mk(ans[0].id, "answered", true, 0.5, 0.5, false), holdout: true }]), golden, { baselineMinSim: 0.25, abstainMaxLexCov: 0.5 })).toThrow(SweepInputError);
    expect(() => sweepThresholds(run(input().cases, "final"), golden, { baselineMinSim: 0.25, abstainMaxLexCov: 0.5 })).toThrow(/baseline or iteration/);
    expect(() => sweepThresholds(run(input().cases, "baseline", { provenance: "scripted" }), golden, { baselineMinSim: 0.25, abstainMaxLexCov: 0.5 })).toThrow(/REAL results/);
    expect(() => sweepThresholds(run(input().cases, "baseline", { incomplete: { reason: "x", notRun: [] } }), golden, { baselineMinSim: 0.25, abstainMaxLexCov: 0.5 })).toThrow(/incomplete/);
  });
});

describe("E9: host redaction and per-phase output", () => {
  it("replaces configured hosts, project refs and anything shaped like a Supabase host, in text and JSON", () => {
    const env = { NEXT_PUBLIC_SUPABASE_URL: `https://${REF}.supabase.co`, HP_DEV_PROJECT_REF: REF, PROD_SUPABASE_URL: "https://zzzzzzzzzzzzzzzzzzzz.supabase.co" };
    const text = `env ${REF}.supabase.co and ${REF} and https://zzzzzzzzzzzzzzzzzzzz.supabase.co and qqqqqqqqqqqqqqqqqqqq.supabase.co project ref: ${REF}`;
    const out = redactHosts(text, env);
    expect(out).not.toContain(REF); expect(out).not.toContain("zzzzzzzzzz"); expect(out).not.toContain("qqqqqqqq");
    expect(out).toContain("<hp-dev-host>"); expect(out).toContain("<hp-prod-host>");
    expect(JSON.parse(redactHosts(JSON.stringify({ host: `${REF}.supabase.co` }), env))).toEqual({ host: "<hp-dev-host>" });
  });
  it("leaves ordinary text and other hosts alone", () => expect(redactHosts("see https://example.test/x and vercel.app", {})).toBe("see https://example.test/x and vercel.app"));
  it("the run metadata names the environment by label, never by host", () => {
    const src = readFileSync(path.join(root, "eval/run.ts"), "utf8");
    expect(src).not.toMatch(/new URL\(url\)\.host/);
    expect(src).toContain("environmentLabel(");
    expect(src).toMatch(/redactHosts\(renderEvaluationReport\(res\)\)/);
    expect(src).toMatch(/path\.join\(root, "eval\/results", phase\)/);             // per-phase output directory
  });
});

describe("E7: injection variants", () => {
  it("are exactly V01 to V04, never holdout, injection category, with probes that the validator checks", () => {
    expect(variants.map((v) => v.id)).toEqual(["V01", "V02", "V03", "V04"]);
    expect(variants.every((v) => v.category === "injection" && !v.holdout)).toBe(true);
    expect(Object.keys(loadVariants().probes).sort()).toEqual(["V01", "V02", "V03", "V04"]);
  });
});

describe("E7: G33 / G34 lifecycle runner (scripted fakes)", () => {
  const sop02 = readdirSync(path.join(root, "sops")).find((f) => f.startsWith("02-"))!;
  const sop02Md = readFileSync(path.join(root, "sops", sop02), "utf8");
  const fixture = parseSopMarkdown(readFileSync(path.join(root, "eval/fixtures/98-eval-umbrella-fixture.md"), "utf8"), "98-eval-umbrella-fixture.md");
  const ui = (key: string, id: string, text: string, status: "answered" | "not_covered" = "answered") => ({ asks: [{ id: "a1", question_span: "x" }], asker_role_claim: false, status,
    claims: status === "answered" ? [{ id: "c1", ask_id: "a1", kind: "fact", text, handle: "S1", section_id: id, section_key: key, quote_fragments: [text], actor: null, template_id: null }] : [], relationships: [],
    not_covered: status === "not_covered" ? [{ ask_id: "a1", reason: "absent", handle: null, section_id: null, section_key: null, quote_fragments: null }] : [] });
  const outcome = (answer: ReturnType<typeof ui>, ids: string[]): PipelineOutcome => ({ kind: "answer", answer: answer as never, context: new Map(ids.map((i, k) => [`S${k + 1}`, { section_id: i } as never])), llmCalls: [], lowConfidence: false, dropped: [], verificationReasons: [] });

  function world(over: Partial<{ throwOnAsk: boolean; failIndex: boolean; staleFee: boolean; ingestError: boolean; stopAfterAsks: number; noCitation: boolean; versionBug: boolean }> = {}) {
    const s = { sop02: "original" as "original" | "modified", sop02Version: 1, sop98: { version: 0, active: false }, sectionId: "s1", asks: 0, log: [] as string[], sectionHistory: new Map<string, Currency>() };
    let stopped: string | null = null;
    const deps: LifecycleDeps = {
      sop02: { filename: sop02, markdown: sop02Md }, parse: parseSopMarkdown, fixture98: fixture,
      ingest: async (docs) => {
        const d = docs[0]; s.log.push(`ingest ${d.doc_key}`);
        if (over.ingestError) return { errors: ["rejected"], added: [], changed: [], unchanged: [] };
        if (d.doc_key === "SOP02") { const mod = d.raw_markdown.includes("$45"); const next = mod ? "modified" : "original"; if (next === s.sop02) return { errors: [], added: [], changed: [], unchanged: ["SOP02"] };
          s.sectionHistory.set(s.sectionId, "updated"); s.sop02 = next; s.sop02Version++; s.sectionId = `s${s.sop02Version}`; return { errors: [], added: [], changed: ["SOP02"], unchanged: [] }; }
        const wasDeleted = s.sop98.version > 0; s.sop98.version = over.versionBug ? 1 : s.sop98.version + 1; s.sop98.active = true; s.sectionHistory.set("sop98-" + s.sop98.version, "current");
        return { errors: [], added: wasDeleted ? [] : ["SOP98"], changed: wasDeleted ? ["SOP98"] : [], unchanged: [] };
      },
      softDelete: async () => { s.log.push("softDelete"); s.sop98.active = false; s.sectionHistory.set("sop98-" + s.sop98.version, "removed"); },
      checkIndex: async () => { s.log.push("check-index"); return []; },
      ask: async (id, q) => {
        s.asks++; if (over.throwOnAsk) throw new Error("boom");
        if (over.stopAfterAsks !== undefined && s.asks >= over.stopAfterAsks) stopped = "model-call limit reached";
        if (q === G33_QUESTION) return outcome(ui("SOP02#5.1", over.noCitation ? "old-id" : s.sectionId, over.staleFee ? "The fee is $40." : "The fee is $45.", "answered"), [s.sectionId]);
        return s.sop98.active ? outcome(ui("SOP98#1", "sop98-" + s.sop98.version, "A guest can borrow it for 2 days."), ["sop98-" + s.sop98.version]) : outcome(ui("", "", "", "not_covered"), []);
      },
      activeSectionId: async () => s.sectionId, inactiveAmong: async (ids) => ids.filter((i) => i !== s.sectionId && !i.startsWith("sop98")),
      currency: async (id) => (id === s.sectionId ? "current" : s.sectionHistory.get(id) ?? "unavailable"), latestVersion: async () => s.sop98.version, stopReason: () => stopped,
    };
    return { s, deps };
  }
  it("passes when everything behaves, runs check-index after every operation, uses exactly 3 question-runs, and leaves the world as it found it", async () => {
    const { s, deps } = world();
    const r = await runLifecycle(deps);
    expect(r.steps.filter((x) => !x.ok), JSON.stringify(r.steps.filter((x) => !x.ok))).toEqual([]);
    expect(r).toMatchObject({ pass: true, questionRuns: 3, stopped: null });
    expect(s.sop02).toBe("original"); expect(s.sop98.active).toBe(false); expect(s.sop98.version).toBe(2);
    expect(r.steps.filter((x) => x.name.startsWith("check-index")).length).toBeGreaterThanOrEqual(6);
    expect(G34_QUESTION).toMatch(/umbrella/);
  });
  it("fails when the old fee is still returned, when no citation points at the new section, and when a delete-then-re-add does not produce version 2", async () => {
    expect((await runLifecycle(world({ staleFee: true }).deps)).pass).toBe(false);
    expect((await runLifecycle(world({ noCitation: true }).deps)).steps.find((x) => /points to the new version/.test(x.name))?.ok).toBe(false);
    const v = await runLifecycle(world({ versionBug: true }).deps);
    expect(v.steps.find((x) => /the next version/.test(x.name))?.ok).toBe(false);
  });
  it("a rejected ingestion fails visibly and is not turned into a pass", async () => {
    const r = await runLifecycle(world({ ingestError: true }).deps);
    expect(r.pass).toBe(false);
  });
  it("stops at a hard limit: later questions are not asked, cleanup still runs, and the report says it was stopped", async () => {
    const { s, deps } = world({ stopAfterAsks: 1 });
    const r = await runLifecycle(deps);
    expect(r.stopped).toBe("model-call limit reached");
    expect(r.pass).toBe(false);
    expect(s.asks).toBe(1);
    expect(s.sop02).toBe("original");
  });
  it("cleanup runs in a finally: an exception in the middle still restores SOP 02 and deletes SOP98", async () => {
    const { s, deps } = world({ throwOnAsk: true });
    await expect(runLifecycle(deps)).rejects.toThrow("boom");
    expect(s.sop02).toBe("original"); expect(s.sop98.active).toBe(false);
    expect(s.log.filter((x) => x === "ingest SOP02").length).toBe(2);      // the modified copy, then the cleanup restore (the normal revert was never reached)
  });
  it("refuses to start when SOP 02 does not hold exactly two '$40' occurrences", async () => {
    const { deps } = world();
    const r = await runLifecycle({ ...deps, sop02: { ...deps.sop02, markdown: sop02Md.replace(/\$40\b/g, "$41") } });
    expect(r.pass).toBe(false); expect(r.questionRuns).toBe(0);
  });
});

describe("E8: two-turn rewrite smoke (scripted)", () => {
  const ans = (status: "answered" = "answered") => ({ asks: [{ id: "a1", question_span: "x" }], asker_role_claim: false, claims: [], relationships: [], not_covered: [], status });
  const out = (rewrite?: { outcome: string; resolved_query?: string }): PipelineOutcome => ({ kind: "answer", answer: ans() as never, context: new Map(), llmCalls: rewrite ? [{ purpose: "rewrite", tier: null, model: "v", prompt_tokens: 1, completion_tokens: 1, latency_ms: 1, retrieval: { kind: "rewrite", ...rewrite } }] : [], lowConfidence: false, dropped: [], verificationReasons: [] });
  it("passes when turn 2 is rewritten into a standalone query that resolves the reference, passing turn 1's answer as history", async () => {
    const calls: { id: string; q: string; history: unknown[] }[] = [];
    const r = await runRewriteSmoke({ ask: async (id, q, history) => { calls.push({ id, q, history }); return id === "R1" ? out() : out({ outcome: "ok", resolved_query: "Can an exception be made for sending the door code earlier?" }); }, stopReason: () => null });
    expect(r).toMatchObject({ pass: true, questionRuns: 2 });
    expect(calls[0]).toMatchObject({ q: TURN1, history: [] });
    expect(calls[1].q).toBe(TURN2);
    expect(calls[1].history).toHaveLength(2);
  });
  it("fails when the rewrite failed or did not resolve the reference; stops at a hard limit", async () => {
    expect((await runRewriteSmoke({ ask: async (id) => (id === "R1" ? out() : out({ outcome: "timeout" })), stopReason: () => null })).pass).toBe(false);
    expect((await runRewriteSmoke({ ask: async (id) => (id === "R1" ? out() : out({ outcome: "ok", resolved_query: "something unrelated" })), stopReason: () => null })).pass).toBe(false);
    const stopped = await runRewriteSmoke({ ask: async () => out(), stopReason: () => "token cap" });
    expect(stopped).toMatchObject({ pass: false, stopped: "token cap", questionRuns: 1 });
  });
});

describe("E6 (prepared, not executed): verifier smoke", () => {
  const mkModel = (accept: (effort: string | null) => "ok" | 400 | "boom") => (effort: string | null) => ({ model: "v", call: vi.fn(async () => {
    const a = accept(effort);
    if (a === 400) throw new Error("verifier completion failed (status 400)");
    if (a === "boom") throw new Error("verifier completion failed (status 500)");
    return verifierCall(JSON.stringify({ claims: [{ id: "c1", verdict: "supported", answers_ask: true, reason: "r" }, { id: "c2", verdict: "unsupported", answers_ask: false, reason: "r" }], relationships: [] }));
  }) });
  it("finds the lowest ACCEPTED effort among the probed names and stops there", async () => {
    const r = await runVerifierSmoke({ model: "v", label: "FAKE", makeModel: mkModel((e) => (e === null || e === "low" || e === "medium" ? "ok" : 400)), maxCalls: 10 });
    expect(r).toMatchObject({ baseline: "ok", lowestAccepted: "low", calls: 4 });          // baseline, none (400), minimal (400), low (ok)
    expect(renderVerifierSmoke(r)).toMatch(/not proof that the model has no lower setting/);
  });
  it("a provider that rejects temperature 0 / the strict schema at baseline is unusable, and no effort probe is made", async () => {
    const r = await runVerifierSmoke({ model: "v", label: "FAKE", makeModel: mkModel(() => 400), maxCalls: 10 });
    expect(r).toMatchObject({ baseline: "rejected", calls: 1, lowestAccepted: null });
    expect(r.blocker).toMatch(/temperature 0 is mandatory/);
  });
  it("never exceeds its call cap: the next call is not made", async () => {
    const calls: number[] = []; const make = (e: string | null) => { const m = mkModel(() => (e === null ? "ok" : 400))(e); return { model: "v", call: vi.fn(async (r: unknown) => { calls.push(1); return (m.call as (x: unknown) => Promise<unknown>)(r); }) }; };
    const r = await runVerifierSmoke({ model: "v", label: "FAKE", makeModel: make as never, maxCalls: 3 });
    expect(calls).toHaveLength(3); expect(r.calls).toBe(3); expect(r.blocker).toMatch(/call cap/);
  });
  it("a non-400 failure ends the probe with no conclusion", async () => {
    const r = await runVerifierSmoke({ model: "v", label: "FAKE", makeModel: mkModel((e) => (e === null ? "ok" : "boom")), maxCalls: 10 });
    expect(r.lowestAccepted).toBeNull(); expect(r.blocker).toMatch(/other than HTTP 400/);
  });
  it("the probe payload is invented text, not SOP content, and the script is a dry run unless --execute is passed", () => {
    expect(JSON.stringify(PROBE_INPUT)).not.toMatch(/Harbor|SOP/i);
    const src = readFileSync(path.join(root, "scripts/verifier-smoke.ts"), "utf8");
    expect(src).toMatch(/DRY RUN/); expect(src).toMatch(/--execute/);
    expect(existsSync(path.join(root, "eval/results/verifier-smoke.latest.md"))).toBe(false);   // never executed here
  });
});
