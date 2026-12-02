import { beforeEach, describe, expect, it, vi } from "vitest";
import { runPipeline, type PipelineOutcome } from "@/lib/rag/pipeline";
import { clearNameMaskCache } from "@/lib/rag/masks";
import { absenceCitedAsks, coveredAsks, settledAsks, tier2Trigger } from "@/lib/rag/tier2";
import { TIER2_MIN_REMAINING_MS, tier2Config } from "@/lib/rag/config";
import type { ChatModel, ModelCallResult } from "@/lib/rag/generate";
import type { ModelOutput, VerifiedAnswer } from "@/lib/rag/schema";
import { DOOR_Q, fakeEmbedder } from "./chat-fixtures";
import { makeCorpusClient } from "./corpus-client";
import { allSections, ask, claim, emptyOutput } from "./rag-fixtures";
import { approveAll, scriptedVerifier } from "./verifier-fixtures";

// A6 step 7: controlled tier 2, through the real pipeline with scripted models and the real corpus.
beforeEach(() => clearNameMaskCache());
const SPAN = "earliest time a door code can be sent";
const CORPUS_SECTIONS = allSections.filter(({ s }) => !s.section_key.endsWith("#0")).length;
const DOOR_FRAG = "Never send door codes earlier than 12:00 PM on the arrival day";
const BAD_FRAG = "Never send door codes earlier than 6:00 AM";
const absent = { ask_id: "a1", reason: "absent" as const, handle: null, quote_fragments: null };

type Step = (userPrompt: string) => ModelOutput | Error;
const handleOf = (prompt: string, key: string) => new RegExp(`handle='(S\\d+)' key='${key.replace(/[#.]/g, "\\$&")}'`).exec(prompt)?.[1] ?? "S0";
const doorClaim = (prompt: string) => claim({ id: "c1", handle: handleOf(prompt, "SOP01#3"), text: "Door codes are never sent earlier than 12:00 PM on the arrival day.", quote_fragments: [DOOR_FRAG] });
const badClaim = (prompt: string) => claim({ id: "c1", handle: handleOf(prompt, "SOP01#3"), text: "Door codes go out at 6:00 AM.", quote_fragments: [BAD_FRAG] });
const withClaims = (...c: ModelOutput["claims"]): ModelOutput => ({ ...emptyOutput(), asks: [ask("a1", SPAN)], claims: c });
const abstain: ModelOutput = { ...emptyOutput(), asks: [ask("a1", SPAN)], not_covered: [absent] };

function seq(...steps: Step[]): ChatModel & { generate: ReturnType<typeof vi.fn> } {
  let i = 0;
  return { model: "scripted-chat", generate: vi.fn(async (req: { user: string }) => {
    const s = steps[i++];
    if (!s) throw new Error("unexpected extra answer call");
    const out = s(req.user);
    if (out instanceof Error) throw out;
    return { text: JSON.stringify(out), promptTokens: 10, completionTokens: 5, latencyMs: 1, finishReason: "stop", refusal: null, model: "scripted-chat" } as ModelCallResult;
  }) };
}
const run = (model: ChatModel, over: { cosine?: number; lexCov?: number; verifier?: ReturnType<typeof scriptedVerifier>; t2?: { bandMaxSim: number; maxTokens: number }; now?: () => number; embedder?: ReturnType<typeof fakeEmbedder>; keys?: string[] } = {}) =>
  runPipeline({ question: DOOR_Q }, { supabase: makeCorpusClient({ directKeys: over.keys ?? ["SOP01#3"], cosine: over.cosine ?? 0.5, lexCov: over.lexCov }).client,
    embedder: over.embedder ?? fakeEmbedder(), model, verifier: over.verifier ?? scriptedVerifier(), tier2: over.t2 ?? { bandMaxSim: 0.45, maxTokens: 40_000 }, now: over.now });
const answerOf = (o: PipelineOutcome) => { if (o.kind !== "answer") throw new Error(`expected an answer, got ${o.stage}:${o.code}`); return o; };
const tiers = (o: PipelineOutcome, purpose: string) => o.llmCalls.filter((c) => c.purpose === purpose).map((c) => c.tier);
const t1Row = (o: PipelineOutcome) => o.llmCalls.find((c) => c.purpose === "answer" && c.tier === 1)!.retrieval as Record<string, unknown>;

describe("trigger (a): total verification failure", () => {
  it("runs a tier over the FULL corpus after tier 1 (with its regeneration) verified nothing, and the tier 2 answer replaces it", async () => {
    const model = seq((p) => withClaims(badClaim(p)), (p) => withClaims(badClaim(p)), (p) => withClaims(doorClaim(p)));
    const o = answerOf(await run(model));
    expect(model.generate).toHaveBeenCalledTimes(3);
    expect(tiers(o, "answer")).toEqual([1, 1, 2]);
    expect(tiers(o, "entailment")).toEqual([2]);                                    // tier 1 had no survivors to judge
    expect(o.answer.status).toBe("answered");
    expect(o.answer.claims[0]).toMatchObject({ section_key: "SOP01#3" });
    const tier2Prompt = (model.generate.mock.calls[2][0] as { user: string }).user;
    expect(tier2Prompt.match(/<sop_section /g)).toHaveLength(CORPUS_SECTIONS);       // same prompt and schema, full corpus
    expect(tier2Prompt.indexOf("key='SOP01#1'")).toBeLessThan(tier2Prompt.indexOf("key='SOP02#1'"));   // ordered by document and section
    expect(o.context.size).toBe(CORPUS_SECTIONS);                                    // the final answer's handles resolve in the tier 2 context
    expect(t1Row(o)).toMatchObject({ tier2_reason: "total_verification_failure", tier2: { reason: "total_verification_failure", outcome: "replaced" } });
    expect(o.llmCalls.find((c) => c.tier === 2 && c.purpose === "answer")!.retrieval).toMatchObject({ tier2_reason: "total_verification_failure", attempt: 1 });
  });
  it("also when entailment drops every claim", async () => {
    const verifier = scriptedVerifier((i, n) => (n < 2 ? { claims: i.claims.map((c) => ({ id: c.id, verdict: "partial", answers_ask: true, reason: "adds" })), relationships: [] } : approveAll(i)));
    const model = seq((p) => withClaims(doorClaim(p)), (p) => withClaims(doorClaim(p)), (p) => withClaims(doorClaim(p)));
    const o = answerOf(await run(model, { verifier }));
    expect(tiers(o, "answer")).toEqual([1, 1, 2]);
    expect(o.answer.status).toBe("answered");
  });
  it("tier 2 has its own regeneration and entailment: at most 2 answer calls and one entailment call per answer attempt in each tier", async () => {
    const model = seq((p) => withClaims(badClaim(p)), (p) => withClaims(badClaim(p)), (p) => withClaims(badClaim(p)), (p) => withClaims(doorClaim(p)), () => new Error("must not be called"));
    const o = answerOf(await run(model));
    expect(model.generate).toHaveBeenCalledTimes(4);
    expect(tiers(o, "answer")).toEqual([1, 1, 2, 2]);
    expect(o.answer.status).toBe("answered");
  });
});

describe("trigger (b): suspected retrieval miss", () => {
  it("runs when an ask ended uncovered with reason absent, the gate did not fire and top cosine < TIER2_BAND_MAX_SIM", async () => {
    const model = seq(() => abstain, (p) => withClaims(doorClaim(p)));
    const o = answerOf(await run(model, { cosine: 0.3 }));
    expect(model.generate).toHaveBeenCalledTimes(2);
    expect(t1Row(o)).toMatchObject({ tier2_reason: "suspected_retrieval_miss", tier2: { outcome: "replaced" } });
    expect(o.answer.status).toBe("answered");
  });
  it("above the band, retrieval was strong: the model's abstention is accepted as final", async () => {
    const model = seq(() => abstain);
    const o = answerOf(await run(model, { cosine: 0.5 }));
    expect(model.generate).toHaveBeenCalledTimes(1);
    expect(t1Row(o).tier2_reason).toBeNull();
    expect(o.answer.status).toBe("not_covered");
  });
  it("the band is configurable (TIER2_BAND_MAX_SIM)", async () => {
    const model = seq(() => abstain, (p) => withClaims(doorClaim(p)));
    await run(model, { cosine: 0.5, t2: { bandMaxSim: 0.6, maxTokens: 40_000 } });
    expect(model.generate).toHaveBeenCalledTimes(2);
  });
  it("never when tier 1 has a covered ask and no total failure (v1.1's 'never' list)", async () => {
    const two: ModelOutput = { ...emptyOutput(), asks: [ask("a1", SPAN), ask("a2", "door code")], claims: [{ ...doorClaim("") , handle: "S1" }], not_covered: [{ ask_id: "a2", reason: "absent", handle: null, quote_fragments: null }] };
    const model = seq(() => two);
    const o = answerOf(await run(model, { cosine: 0.3 }));
    expect(model.generate).toHaveBeenCalledTimes(1);
    expect(o.answer.status).toBe("partial");
  });
  it("never for an ask the model settled with a cited statement of absence (sop_says_not_covered / excluded_resource)", async () => {
    const sec = allSections.find(({ s }) => s.content_md.includes("Guest asks about EV charging"))!.s;      // a table row stating the topic is not covered
    const lines = sec.content_md.split("\n");
    const frags = [lines.find((l) => l.trim().startsWith("|"))!.trim(), lines.find((l) => l.includes("EV charging"))!.trim()];
    const model = seq((p) => ({ ...emptyOutput(), asks: [ask("a1", SPAN)], not_covered: [{ ask_id: "a1", reason: "sop_says_not_covered", handle: handleOf(p, sec.section_key), quote_fragments: frags }] }));
    const o = answerOf(await run(model, { cosine: 0.3, keys: [sec.section_key] }));
    expect(o.answer.not_covered[0]).toMatchObject({ reason: "sop_says_not_covered" });
    expect(model.generate).toHaveBeenCalledTimes(1);
  });
  it("never for low confidence (no model call at all)", async () => {
    const model = seq(() => abstain);
    const o = answerOf(await run(model, { cosine: 0.05, lexCov: 0.1 }));
    expect(o.lowConfidence).toBe(true);
    expect(model.generate).not.toHaveBeenCalled();
  });
});

describe("limits and failure handling", () => {
  it("is skipped, and logged, when fewer than 35 s of the deadline remain", async () => {
    const t = { v: 0 };
    const embedder = fakeEmbedder(async () => { t.v += 60_000; return [[0.1, 0.2, 0.3]]; });      // 30 s left: enough for tier 1, not for tier 2
    expect(90_000 - 60_000).toBeLessThan(TIER2_MIN_REMAINING_MS);
    const model = seq((p) => withClaims(badClaim(p)), (p) => withClaims(badClaim(p)));
    const o = answerOf(await run(model, { embedder, now: () => t.v }));
    expect(model.generate.mock.calls.length).toBeLessThanOrEqual(2);
    expect(t1Row(o)).toMatchObject({ tier2_reason: "total_verification_failure", tier2: { outcome: "skipped_deadline" } });
    expect(tiers(o, "answer").every((x) => x === 1)).toBe(true);
    expect(o.answer.status).toBe("not_covered");
  });
  it("is skipped, and logged, when the corpus exceeds TIER2_MAX_TOKENS", async () => {
    const model = seq((p) => withClaims(badClaim(p)), (p) => withClaims(badClaim(p)));
    const o = answerOf(await run(model, { t2: { bandMaxSim: 0.45, maxTokens: 1000 } }));
    expect(model.generate).toHaveBeenCalledTimes(2);
    expect(t1Row(o).tier2).toMatchObject({ outcome: "skipped_over_budget", corpus_tokens: expect.any(Number) });
    expect((t1Row(o).tier2 as { corpus_tokens: number }).corpus_tokens).toBeGreaterThan(1000);
  });
  it("a failing tier 2 keeps tier 1's verified result (no error, the failure is recorded)", async () => {
    const model = seq((p) => withClaims(badClaim(p)), (p) => withClaims(badClaim(p)), () => new Error("SECRET-DETAIL"));
    const o = answerOf(await run(model));
    expect(o.answer.status).toBe("not_covered");
    expect(o.answer.not_covered).toEqual([expect.objectContaining({ reason: "unverified" })]);
    expect(t1Row(o).tier2).toMatchObject({ outcome: "failed", stage: "generation", code: "transport" });
    expect(JSON.stringify(o.llmCalls)).not.toContain("SECRET-DETAIL");
  });
  it("a failing tier 2 entailment call also keeps tier 1", async () => {
    const verifier = scriptedVerifier(() => "not json");
    const model = seq((p) => withClaims(badClaim(p)), (p) => withClaims(badClaim(p)), (p) => withClaims(doorClaim(p)));
    const o = answerOf(await run(model, { verifier }));
    expect(t1Row(o).tier2).toMatchObject({ outcome: "failed", stage: "entailment", code: "invalid_output" });
    expect(o.answer.status).toBe("not_covered");
  });
  it("tier 2 may still abstain: tier 1's result stands", async () => {
    const model = seq((p) => withClaims(badClaim(p)), (p) => withClaims(badClaim(p)), () => abstain);
    const o = answerOf(await run(model));
    expect(t1Row(o).tier2).toMatchObject({ outcome: "kept_tier1" });
    expect(o.context.size).toBeLessThan(CORPUS_SECTIONS);                              // tier 1's context
  });
  it("a tier 1 ERROR is an error: tier 2 is never a way around an infrastructure failure", async () => {
    const model = seq(() => new Error("boom"));
    const o = await run(model);
    expect(o).toMatchObject({ kind: "error", stage: "generation" });
    expect(model.generate).toHaveBeenCalledTimes(1);
  });
  it("per question at most two tiers, so at most 4 answer calls and 4 entailment calls", async () => {
    const model = seq((p) => withClaims(badClaim(p)), (p) => withClaims(badClaim(p)), (p) => withClaims(badClaim(p)), (p) => withClaims(badClaim(p)), () => new Error("no fifth call"));
    const verifier = scriptedVerifier();
    await run(model, { verifier });
    expect(model.generate.mock.calls.length).toBeLessThanOrEqual(4);
    expect(verifier.call.mock.calls.length).toBeLessThanOrEqual(4);
  });
  it("private reasons of tier 2 judgements carry tier 2", async () => {
    const model = seq((p) => withClaims(badClaim(p)), (p) => withClaims(badClaim(p)), (p) => withClaims(doorClaim(p)));
    const o = answerOf(await run(model));
    expect(o.verificationReasons.map((r) => [r.tier, r.attempt, r.claim_id, r.kept])).toEqual([[2, 1, "c1", true]]);
  });
});

describe("decision functions", () => {
  const answer = (over: Partial<VerifiedAnswer>): VerifiedAnswer => ({ asks: [{ id: "a1", question_span: "x" }], asker_role_claim: false, claims: [], relationships: [], not_covered: [], status: "not_covered", ...over });
  const nc = (reason: string, ask_id = "a1") => ({ ask_id, reason, handle: null, section_id: null, section_key: null, quote_fragments: null }) as never;
  const cl = (ask_id = "a1") => ({ id: "c", ask_id }) as never;
  it("(a) needs production of claims or relationships and nothing verified, including no cited absence", () => {
    expect(tier2Trigger({ answer: answer({ not_covered: [nc("unverified")] }), produced: true, topCosine: 0.9, bandMaxSim: 0.45 })).toBe("total_verification_failure");
    expect(tier2Trigger({ answer: answer({}), produced: false, topCosine: 0.9, bandMaxSim: 0.45 })).toBeNull();
    expect(tier2Trigger({ answer: answer({ not_covered: [nc("sop_says_not_covered")] }), produced: true, topCosine: 0.9, bandMaxSim: 0.45 })).toBeNull();
    expect(tier2Trigger({ answer: answer({ claims: [cl()] }), produced: true, topCosine: 0.1, bandMaxSim: 0.45 })).toBeNull();
  });
  it("(b) needs an uncovered ask with reason absent and cosine strictly below the band", () => {
    const a = answer({ not_covered: [nc("absent")] });
    expect(tier2Trigger({ answer: a, produced: false, topCosine: 0.44, bandMaxSim: 0.45 })).toBe("suspected_retrieval_miss");
    expect(tier2Trigger({ answer: a, produced: false, topCosine: 0.45, bandMaxSim: 0.45 })).toBeNull();
    expect(tier2Trigger({ answer: a, produced: false, topCosine: null, bandMaxSim: 0.45 })).toBeNull();
    expect(tier2Trigger({ answer: answer({ not_covered: [nc("needs_unstated_step")] }), produced: false, topCosine: 0.1, bandMaxSim: 0.45 })).toBeNull();
    expect(tier2Trigger({ answer: answer({ not_covered: [nc("absent"), nc("excluded_resource")] }), produced: false, topCosine: 0.1, bandMaxSim: 0.45 })).toBeNull();
  });
  it("settledAsks counts covered and absence-cited asks once each", () => {
    const a = answer({ asks: [{ id: "a1", question_span: "x" }, { id: "a2", question_span: "y" }, { id: "a3", question_span: "z" }], claims: [cl("a1")], not_covered: [nc("excluded_resource", "a2"), nc("absent", "a3")] });
    expect([...coveredAsks(a)]).toEqual(["a1"]);
    expect([...absenceCitedAsks(a)]).toEqual(["a2"]);
    expect(settledAsks(a)).toBe(2);
  });
  it("config: TIER2_BAND_MAX_SIM defaults to 0.45 and TIER2_MAX_TOKENS to 40000; invalid values are rejected", () => {
    expect(tier2Config({})).toEqual({ bandMaxSim: 0.45, maxTokens: 40_000 });
    expect(tier2Config({ TIER2_BAND_MAX_SIM: "0.35", TIER2_MAX_TOKENS: "20000" })).toEqual({ bandMaxSim: 0.35, maxTokens: 20_000 });
    for (const bad of [{ TIER2_BAND_MAX_SIM: "2" }, { TIER2_BAND_MAX_SIM: "x" }, { TIER2_MAX_TOKENS: "0" }, { TIER2_MAX_TOKENS: "1.5" }]) expect(() => tier2Config(bad)).toThrow();
  });
});
