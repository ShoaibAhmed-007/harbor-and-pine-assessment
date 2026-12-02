import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { appendFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { BudgetGuard, BudgetStopError, estimateInputTokens, type Prices } from "@/lib/eval/budget";
import { APPROVED_PLAN } from "@/lib/eval/plan";
import { Ledger, LedgerCorruptError, LedgerLockedError, admissionProblems, readLedger, replay } from "@/lib/eval/ledger";
import type { ChatModel, ModelCallResult } from "@/lib/rag/generate";
import type { VerifierModel } from "@/lib/rag/verifier";
import type { Embedder } from "@/lib/ingest/embed";

// E1 (ledger, admission) and E2 (hard stops), with fake model, verifier and embedding clients: the provider mocks record every call, so
// "stops BEFORE exceeding the limit" is proven by the provider never being invoked.
let dir: string, file: string;
beforeEach(() => { dir = mkdtempSync(path.join(tmpdir(), "hp-ledger-")); file = path.join(dir, "ledger.jsonl"); });
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const prices: Prices = { chatIn: 1, chatOut: 2, verifierIn: 1, verifierOut: 2, embedIn: 1 };      // arbitrary test numbers, not real prices
const BIG = { maxTokens: 1e12, maxUsd: 1e9 };
const res = (over: Partial<ModelCallResult> = {}): ModelCallResult => ({ text: "{}", promptTokens: 100, completionTokens: 20, latencyMs: 1, finishReason: "stop", refusal: null, model: "m", ...over });
const chat = () => ({ model: "chat", generate: vi.fn(async () => res()) }) satisfies ChatModel;
const verifier = () => ({ model: "ver", call: vi.fn(async () => res()) }) satisfies VerifierModel;
const embedder = () => ({ model: "emb", embed: vi.fn(async (t: string[]) => t.map(() => [0])) }) satisfies Embedder;
const creq = { system: "s", user: "u", maxOutputTokens: 1000, timeoutMs: 1000 };
const vreq = { ...creq, schemaName: "claim_entailment", schema: { type: "object" } };
const open = () => Ledger.open(file);

describe("ledger", () => {
  it("is an append-only hash chain that verifies on open", () => {
    const l = open(); l.phaseStart({ phase: "baseline", plannedRuns: 66, runsPerCase: 3, caseIds: ["G01"], config: {}, approvedExtra: null }); l.runStart("baseline", "G01", 0); l.close();
    const entries = readLedger(file);
    expect(entries.map((e) => e.seq)).toEqual([1, 2]);
    expect(entries[1].prev).toBe(entries[0].hash);
    expect(Ledger.peek(file).entries).toBe(2);
  });
  it("detects an edited line, a reordered pair and a deleted middle line", () => {
    const l = open(); for (let i = 0; i < 4; i++) l.runStart("iterate", `G0${i}`, 0); l.close();
    const lines = readFileSync(file, "utf8").split("\n").filter(Boolean);
    writeFileSync(file, [lines[0], lines[1].replace("G01", "G09"), lines[2], lines[3]].join("\n") + "\n");
    expect(() => readLedger(file)).toThrow(LedgerCorruptError);
    writeFileSync(file, [lines[0], lines[2], lines[1], lines[3]].join("\n") + "\n");
    expect(() => readLedger(file)).toThrow(LedgerCorruptError);
    writeFileSync(file, [lines[0], lines[2], lines[3]].join("\n") + "\n");
    expect(() => readLedger(file)).toThrow(LedgerCorruptError);
  });
  it("a corrupt ledger refuses to open and leaves no lock behind", () => {
    const l = open(); l.runStart("iterate", "G01", 0); l.close();
    appendFileSync(file, "not json\n");
    expect(() => open()).toThrow(LedgerCorruptError);
    expect(existsSync(`${file}.lock`)).toBe(false);
  });
  it("is exclusive: a second open is refused until the first closes; a leftover lock is never removed automatically", () => {
    const l = open();
    expect(() => open()).toThrow(LedgerLockedError);
    l.close();
    const l2 = open(); l2.close();
    writeFileSync(`${file}.lock`, "12345\n");                                   // a crashed run
    expect(() => open()).toThrow(/may still be spending/);
  });
  it("calls are written BEFORE they are made: an unclosed call is still counted at its reservation", () => {
    const l = open(); l.callStart("baseline", "chat", 5000, 0.5); l.callStart("baseline", "embedding", 10, 0.001);
    const s = l.state(); l.close();
    expect(s).toMatchObject({ mainModelCalls: 1, mainEmbeddingRequests: 1, openCalls: 2, tokens: 5010 });
    expect(s.usd).toBeCloseTo(0.501);
  });
  it("a closed call is counted at its actual usage", () => {
    const l = open(); const id = l.callStart("baseline", "chat", 5000, 0.5); l.callEnd(id, 120, 0.01, false);
    expect(l.state()).toMatchObject({ tokens: 120, openCalls: 0 }); l.close();
  });
  it("extra phases have their own buckets and never draw on the approved 702", () => {
    const l = open(); l.callStart("lifecycle", "chat", 1, 0); l.callStart("rewrite-smoke", "verifier", 1, 0);
    expect(l.state()).toMatchObject({ mainModelCalls: 0, extraModelCalls: { lifecycle: 1, "rewrite-smoke": 1 } }); l.close();
  });
  it("a reload sees exactly what was written (survives the process)", () => {
    const l = open(); const id = l.callStart("baseline", "chat", 100, 0.1); l.callEnd(id, 50, 0.05, false); l.close();
    expect(Ledger.peek(file)).toMatchObject({ mainModelCalls: 1, tokens: 50 });
  });
});

describe("admission: the schedule and the holdout rule", () => {
  const st = (build: (l: Ledger) => void) => { const l = open(); build(l); const s = l.state(); l.close(); rmSync(file); return s; };
  const start = (l: Ledger, phase: Parameters<Ledger["phaseStart"]>[0]["phase"], n = 66) => l.phaseStart({ phase, plannedRuns: n, runsPerCase: 3, caseIds: [], config: {}, approvedExtra: null });
  const runs = (l: Ledger, phase: Parameters<Ledger["runStart"]>[0], n: number, id = "G01") => { for (let i = 0; i < n; i++) l.runStart(phase, id, i); };

  it("an empty ledger admits the baseline and refuses everything that depends on it", () => {
    const s = replay([]);
    expect(admissionProblems(s, "baseline", 66, null)).toEqual([]);
    expect(admissionProblems(s, "iterate", 22, null).join()).toMatch(/no completed baseline/);
    expect(admissionProblems(s, "final", 90, null).join()).toMatch(/no completed baseline/);
    expect(admissionProblems(s, "injection", 12, null)).toEqual([]);
  });
  it("the baseline runs once, even if it stopped early", () => {
    const s = st((l) => { start(l, "baseline"); runs(l, "baseline", 5); l.phaseEnd("baseline", "stopped", "token cap"); });
    expect(admissionProblems(s, "baseline", 66, null).join()).toMatch(/already been started/);
    expect(admissionProblems(s, "iterate", 22, null).join()).toMatch(/no completed baseline/);   // a stopped baseline is not a completed one
  });
  it("iteration is capped at 66 question-runs in total, across invocations", () => {
    const s = st((l) => { start(l, "baseline"); l.phaseEnd("baseline", "complete"); start(l, "iterate", 44); runs(l, "iterate", 44); l.phaseEnd("iterate", "complete"); });
    expect(admissionProblems(s, "iterate", 22, null)).toEqual([]);
    expect(admissionProblems(s, "iterate", 23, null).join()).toMatch(/iteration budget/);
  });
  it("the final evaluation needs a completed baseline and runs exactly once; the holdout is consumed by the first holdout question-run", () => {
    const ok = st((l) => { start(l, "baseline"); l.phaseEnd("baseline", "complete"); });
    expect(admissionProblems(ok, "final", 90, null)).toEqual([]);
    const consumed = st((l) => { start(l, "baseline"); l.phaseEnd("baseline", "complete"); start(l, "final", 90); runs(l, "final", 1, "G01"); runs(l, "final", 1, "G05"); l.phaseEnd("final", "stopped", "budget"); });
    expect(consumed.holdoutConsumed).toBe(true);
    expect(admissionProblems(consumed, "final", 90, null).join()).toMatch(/holdout is consumed and is never evaluated twice/);
  });
  it("even a final that stopped BEFORE any holdout case is not repeatable (the phase was started)", () => {
    const s = st((l) => { start(l, "baseline"); l.phaseEnd("baseline", "complete"); start(l, "final", 90); runs(l, "final", 3, "G01"); l.phaseEnd("final", "failed", "x"); });
    expect(s.holdoutConsumed).toBe(false);
    expect(admissionProblems(s, "final", 90, null).join()).toMatch(/already started/);
  });
  it("no tuning after the final evaluation has started (baseline or iterate would no longer be holdout-pure)", () => {
    const s = st((l) => { start(l, "baseline"); l.phaseEnd("baseline", "complete"); start(l, "final", 90); });
    expect(admissionProblems(s, "iterate", 1, null).join()).toMatch(/no longer be holdout-pure/);
  });
  it("the injection budget is 12 question-runs in total", () => {
    const s = st((l) => { start(l, "injection", 12); runs(l, "injection", 12, "V01"); });
    expect(admissionProblems(s, "injection", 12, null).join()).toMatch(/injection budget/);
  });
  it("234 question-runs in total across the four phases", () => {
    const s = st((l) => { runs(l, "baseline", 66); runs(l, "iterate", 66); runs(l, "final", 90); runs(l, "injection", 11); });
    expect(admissionProblems(s, "injection", 1, null).join()).not.toMatch(/approved total/);
    expect(admissionProblems(s, "injection", 2, null).join()).toMatch(/approved total of 234/);
  }, 60_000);
  it("702 model calls: once they are used no approved phase may start", () => {
    const s = st((l) => { for (let i = 0; i < APPROVED_PLAN.totalModelCalls; i++) l.callStart("baseline", "chat", 1, 0); });
    expect(admissionProblems(s, "injection", 12, null).join()).toMatch(/702 model calls are already used/);
  }, 60_000);
  it("lifecycle and rewrite-smoke need the exact approval flag and stay within their own tiny quota", () => {
    const s = replay([]);
    expect(admissionProblems(s, "lifecycle", 3, null).join()).toMatch(/--approved-extra=lifecycle:3:9/);
    expect(admissionProblems(s, "lifecycle", 3, "lifecycle:3:10").join()).toMatch(/needs the user's explicit approval/);
    expect(admissionProblems(s, "lifecycle", 3, "lifecycle:3:9")).toEqual([]);
    expect(admissionProblems(s, "rewrite-smoke", 2, "rewrite-smoke:2:7")).toEqual([]);
    const used = st((l) => { runs(l, "lifecycle", 3); });
    expect(admissionProblems(used, "lifecycle", 1, "lifecycle:3:9").join()).toMatch(/already used/);
  });
  it("a crashed run (an unclosed call) is flagged", () => {
    const s = st((l) => { l.callStart("baseline", "chat", 1, 0); });
    expect(admissionProblems(s, "baseline", 66, null).join()).toMatch(/never closed/);
  });
});

describe("hard stops (fake clients; the provider is never invoked past a limit)", () => {
  const guardFor = (l: Ledger, phase: "baseline" | "lifecycle" = "baseline", caps = BIG, p = prices) => new BudgetGuard({ ledger: l, phase, prices: p, caps });

  it("model-call limit: with 701 of the 702 used, exactly one more call is made and the next is refused BEFORE it reaches the provider", async () => {
    const l = open(); for (let i = 0; i < APPROVED_PLAN.totalModelCalls - 1; i++) l.callEnd(l.callStart("baseline", "chat", 1, 0), 1, 0, false);
    const g = guardFor(l), c = chat(), m = g.wrapChat(c);
    await m.generate(creq);
    await expect(m.generate(creq)).rejects.toBeInstanceOf(BudgetStopError);
    expect(c.generate).toHaveBeenCalledTimes(1);
    expect(g.tripped).toMatch(/model-call limit/);
    expect(l.state().mainModelCalls).toBe(702);
    l.close();
  }, 30_000);
  it("per-question-run limit: the 9th model call of one run is refused; the guard stays tripped for every later call and run", async () => {
    const l = open(), g = guardFor(l), c = chat(), v = verifier(), cm = g.wrapChat(c), vm = g.wrapVerifier(v);
    g.beginRun("G01", 0);
    for (let i = 0; i < 4; i++) { await cm.generate(creq); await vm.call(vreq); }
    expect(c.generate.mock.calls.length + v.call.mock.calls.length).toBe(8);
    await expect(cm.generate(creq)).rejects.toThrow(/per-question-run limit/);
    expect(c.generate).toHaveBeenCalledTimes(4);
    await expect(vm.call(vreq)).rejects.toBeInstanceOf(BudgetStopError);
    expect(v.call).toHaveBeenCalledTimes(4);
    expect(() => g.beginRun("G02", 0)).toThrow(BudgetStopError);
    l.close();
  });
  it("once tripped by ANY limit the guard refuses every kind of call (an embedding-limit trip also stops model calls)", async () => {
    const l = open(), g = guardFor(l, "lifecycle"), e = embedder(), c = chat();
    const em = g.wrapEmbedder(e), cm = g.wrapChat(c);
    for (let i = 0; i < 6; i++) await em.embed(["x"]);
    await expect(em.embed(["x"])).rejects.toBeInstanceOf(BudgetStopError);
    await expect(cm.generate(creq)).rejects.toBeInstanceOf(BudgetStopError);      // well inside the model-call limit, still refused
    expect(c.generate).not.toHaveBeenCalled();
    l.close();
  });
  it("the run counter resets between question-runs", async () => {
    const l = open(), g = guardFor(l), cm = g.wrapChat(chat());
    for (const id of ["G01", "G02", "G03"]) { g.beginRun(id, 0); for (let i = 0; i < 8; i++) await cm.generate(creq); g.endRun(); }
    expect(g.tripped).toBeNull();
    expect(l.state().runsByPhase.baseline).toBe(3);
    l.close();
  });
  it("rewrite calls count as model calls (a verifier call with the standalone_query schema)", async () => {
    const l = open(), g = guardFor(l), v = g.wrapVerifier(verifier());
    g.beginRun("R2", 0); await v.call({ ...vreq, schemaName: "standalone_query" }); await v.call(vreq);
    const kinds = readLedger(file).filter((e) => e.type === "call_start").map((e) => (e as { kind: string }).kind);
    expect(kinds).toEqual(["rewrite", "verifier"]);
    expect(l.state().mainModelCalls).toBe(2);
    l.close();
  });
  it("token cap: a call whose worst-case reservation would pass the cap is refused before the provider", async () => {
    const l = open(), reserve = estimateInputTokens(2 + 0) + 1000;     // roughly the smallest reservation of creq plus the schema overhead
    const g = guardFor(l, "baseline", { maxTokens: reserve, maxUsd: 1e9 }), c = chat();
    await expect(g.wrapChat(c).generate(creq)).rejects.toThrow(/token cap would be exceeded/);
    expect(c.generate).not.toHaveBeenCalled();
    expect(l.state().mainModelCalls).toBe(0);                          // refused calls are not written as spent
    l.close();
  });
  it("token cap: calls proceed until the next reservation would cross it, with actual usage counted in between; the cap is never exceeded", async () => {
    const l = open(), c = chat(), g = guardFor(l, "baseline", { maxTokens: 2500, maxUsd: 1e9 }), m = g.wrapChat(c);   // one reservation is about 1.8k tokens; one actual call used 120
    for (let i = 0; i < 40 && !g.tripped; i++) { try { await m.generate(creq); } catch (e) { if (!(e instanceof BudgetStopError)) throw e; } }
    expect(g.tripped).toMatch(/token cap/);
    expect(g.usage.tokens).toBeLessThanOrEqual(2500);
    expect(c.generate.mock.calls.length).toBeGreaterThan(1);
    expect(c.generate.mock.calls.length).toBeLessThan(10);
    l.close();
  });
  it("spend cap: refused before the provider when the estimated cost of the reservation would pass it; never exceeded", async () => {
    const l = open(), c = chat(), g = guardFor(l, "baseline", { maxTokens: 1e12, maxUsd: 0.0005 }), m = g.wrapChat(c);   // output reservation alone: 1000 x 2 / 1e6 = 0.002
    await expect(m.generate(creq)).rejects.toThrow(/spend cap would be exceeded/);
    expect(c.generate).not.toHaveBeenCalled();
    l.close();
  });
  it("spend is the actual usage at the configured prices once a call completes, and the ledger agrees", async () => {
    const l = open(), g = guardFor(l), m = g.wrapChat({ model: "c", generate: async () => res({ promptTokens: 1000, completionTokens: 500 }) });
    await m.generate(creq);
    expect(g.usage.tokens).toBe(1500);
    expect(g.usage.usd).toBeCloseTo((1000 * 1 + 500 * 2) / 1e6);
    expect(l.state().tokens).toBe(1500);
    expect(l.state().usd).toBeCloseTo(g.usage.usd);
    l.close();
  });
  it("a call that reports no usage, or fails, stays at its full worst-case reservation (billing unknown)", async () => {
    const l = open(), g = guardFor(l);
    await g.wrapChat({ model: "c", generate: async () => res({ promptTokens: null, completionTokens: null }) }).generate(creq);
    const afterUnknown = g.usage.tokens;
    expect(afterUnknown).toBeGreaterThan(1000);                        // the worst-case reservation (output cap alone is 1000), not a smaller guess
    await expect(g.wrapChat({ model: "c", generate: async () => { throw new Error("boom"); } }).generate(creq)).rejects.toThrow("boom");
    expect(g.usage.tokens).toBeGreaterThan(afterUnknown + 1000);       // the failed call kept its reservation
    expect(readLedger(file).filter((e) => e.type === "call_end").every((e) => (e as { estimated: boolean }).estimated)).toBe(true);
    l.close();
  });
  it("embedding limit (separate from model calls): refused before the provider; tokens and spend are counted", async () => {
    const l = open(), g = guardFor(l, "lifecycle"), e = embedder(), m = g.wrapEmbedder(e);
    for (let i = 0; i < 6; i++) await m.embed(["hello world"]);
    await expect(m.embed(["x"])).rejects.toThrow(/embedding request limit/);
    expect(e.embed).toHaveBeenCalledTimes(6);
    expect(g.usage).toMatchObject({ embeddingRequests: 6, modelCalls: 0 });
    expect(g.usage.tokens).toBeGreaterThan(0);
    l.close();
  });
  it("the lifecycle bucket is its own: 9 model calls, then refused, without touching the approved pool", async () => {
    const l = open(), g = guardFor(l, "lifecycle"), c = chat(), m = g.wrapChat(c);
    for (let i = 0; i < 9; i++) { if (i % 3 === 0) { g.endRun(); g.beginRun(`L${i}`, 0); } await m.generate(creq); }
    await expect(m.generate(creq)).rejects.toThrow(/model-call limit/);
    expect(c.generate).toHaveBeenCalledTimes(9);
    expect(l.state()).toMatchObject({ mainModelCalls: 0, extraModelCalls: { lifecycle: 9 } });
    l.close();
  });
  it("a new guard in a later process starts from the ledger: the pool already used is not available again", async () => {
    const l = open(), g1 = guardFor(l), m1 = g1.wrapChat(chat()); for (let i = 0; i < 5; i++) await m1.generate(creq); l.close();
    const l2 = open(), g2 = guardFor(l2);
    expect(g2.usage.tokens).toBe(l2.state().tokens);
    expect(g2.usage.remainingModelCalls).toBe(APPROVED_PLAN.totalModelCalls - 5);
    l2.close();
  });
  it("Tier 2 and regeneration calls are ordinary chat and verifier calls and are counted like any other", async () => {
    const l = open(), g = guardFor(l), cm = g.wrapChat(chat()), vm = g.wrapVerifier(verifier());
    g.beginRun("G01", 0);
    for (let i = 0; i < 2; i++) { await cm.generate(creq); await vm.call(vreq); }       // tier 1: answer + entailment, then its regeneration
    for (let i = 0; i < 2; i++) { await cm.generate(creq); await vm.call(vreq); }       // tier 2: the same
    expect(g.usage.modelCalls).toBe(8);
    await expect(cm.generate(creq)).rejects.toBeInstanceOf(BudgetStopError);
    l.close();
  });
});
