import { beforeEach, describe, expect, it, vi } from "vitest";
import { runPipeline, type PipelineOutcome } from "@/lib/rag/pipeline";
import { clearNameMaskCache } from "@/lib/rag/masks";
import { ENTAILMENT_MAX_OUTPUT_TOKENS, ENTAILMENT_SYSTEM_PROMPT } from "@/lib/rag/verifier";
import type { ChatModel, ModelCallResult } from "@/lib/rag/generate";
import type { EntailmentInput, EntailmentOutput } from "@/lib/rag/entailment";
import type { ModelOutput } from "@/lib/rag/schema";
import { DOOR_Q, fakeEmbedder, makeUserClient } from "./chat-fixtures";
import { ask, claim, emptyOutput } from "./rag-fixtures";
import { approveAll, hangingVerifier, scriptedVerifier, throwingVerifier, verifierCall } from "./verifier-fixtures";

// A8 stage 2 (entailment), the failure policy and regeneration, through the real pipeline with scripted models only.
// S1 = SOP01#3 (door codes), S2 = SOP05#3 (deposit hold); real SOP text, real stage 1.
beforeEach(() => clearNameMaskCache());

const SPAN = "earliest time a door code can be sent";
const door = claim({ id: "c1", handle: "S1", text: "Door codes are never sent earlier than 12:00 PM on the arrival day.", quote_fragments: ["Never send door codes earlier than 12:00 PM on the arrival day"] });
const va = claim({ id: "c2", handle: "S2", kind: "exception", text: "The VA never cancels on their own.", quote_fragments: ["The VA never cancels on their own"] });
const gel = claim({ id: "c3", handle: "S2", kind: "authority", actor: "Guest Experience Lead", text: "The Guest Experience Lead decides whether to cancel the booking.",
  quote_fragments: ["the Guest Experience Lead decides whether to cancel the booking"] });
const out = (over: Partial<ModelOutput>): ModelOutput => ({ ...emptyOutput(), asks: [ask("a1", SPAN)], ...over });

type Step = ModelOutput | Error | Partial<ModelCallResult>;
function seqModel(...steps: Step[]): ChatModel & { generate: ReturnType<typeof vi.fn> } {
  let i = 0;
  return { model: "scripted-chat", generate: vi.fn(async () => {
    const s = steps[i++];
    if (s === undefined) throw new Error("unexpected extra answer call");
    if (s instanceof Error) throw s;
    const base: ModelCallResult = { text: "", promptTokens: 100, completionTokens: 30, latencyMs: 10, finishReason: "stop", refusal: null, model: "scripted-chat" };
    return "text" in s || "refusal" in s || "finishReason" in s ? { ...base, ...s } : { ...base, text: JSON.stringify(s) };
  }) };
}
// Verdicts by claim id; everything else is supported and answers its ask.
const verdicts = (v: Record<string, "partial" | "unsupported" | "notAnswering">, rel: Record<string, boolean> = {}) => (i: EntailmentInput): EntailmentOutput => ({
  claims: i.claims.map((c) => ({ id: c.id, verdict: v[c.id] === "partial" ? "partial" : v[c.id] === "unsupported" ? "unsupported" : "supported",
    answers_ask: v[c.id] !== "notAnswering", reason: `reason for ${c.id}` })),
  relationships: i.relationships.map((r) => ({ id: r.id, type_ok: rel[r.id] ?? true })),
});

// Tier 2 is switched off here (maxTokens 1: the corpus never fits) so these tests isolate ONE tier; tier 2 has its own file.
const run = (model: ChatModel, verifier: ReturnType<typeof scriptedVerifier> | ReturnType<typeof throwingVerifier>, over: { keys?: string[]; limits?: object; now?: () => number; embedder?: ReturnType<typeof fakeEmbedder> } = {}) =>
  runPipeline({ question: DOOR_Q }, { supabase: makeUserClient({ hybridKeys: over.keys ?? ["SOP01#3", "SOP05#3"] }).client, embedder: over.embedder ?? fakeEmbedder(), model,
    verifier, limits: over.limits as never, now: over.now, tier2: { bandMaxSim: 0.45, maxTokens: 1 } });
const answerOf = (o: PipelineOutcome) => { if (o.kind !== "answer") throw new Error(`expected an answer, got ${o.stage}:${o.code}`); return o; };
const rowsOf = (o: PipelineOutcome, purpose: string) => o.llmCalls.filter((c) => c.purpose === purpose);

describe("stage 2 request and logging", () => {
  it("sends A8's inputs per claim (text, kind, actor, ask span, fragments, heading path, owner) and the mandatory call shape", async () => {
    const verifier = scriptedVerifier();
    const o = answerOf(await run(seqModel(out({ claims: [door, gel] })), verifier));
    expect(verifier.call).toHaveBeenCalledTimes(1);
    const req = verifier.call.mock.calls[0][0] as { system: string; user: string; maxOutputTokens: number; timeoutMs: number };
    expect(req.system).toBe(ENTAILMENT_SYSTEM_PROMPT);
    expect(req.maxOutputTokens).toBe(ENTAILMENT_MAX_OUTPUT_TOKENS);
    expect(req.timeoutMs).toBeLessThanOrEqual(15_000);
    const sent = JSON.parse(req.user) as EntailmentInput;
    expect(sent.claims[0]).toEqual({ id: "c1", kind: "fact", actor: null, text: door.text, question_span: SPAN, quote_fragments: door.quote_fragments,
      heading_path: expect.stringContaining("3."), owner: "Guest Experience Lead" });
    expect(sent.claims[1]).toMatchObject({ id: "c3", kind: "authority", actor: "Guest Experience Lead" });
    expect(sent.relationships).toEqual([]);
    expect(o.answer.status).toBe("answered");
  });
  it("one entailment row per attempt, after the answer row; kept claims carry verdict, answers_ask and reason", async () => {
    const o = answerOf(await run(seqModel(out({ claims: [door] })), scriptedVerifier()));
    expect(o.llmCalls.map((c) => c.purpose)).toEqual(["embedding", "answer", "entailment"]);
    expect(o.answer.claims[0].verification).toMatchObject({ d1: true, d2: true, d3: true, d5: true, entailment: "supported", answers_ask: true, reason: "quote states it" });
    const e = rowsOf(o, "entailment")[0];
    expect(e).toMatchObject({ tier: 1, model: "scripted-verifier", prompt_tokens: 200, completion_tokens: 60 });
    expect(e.retrieval).toMatchObject({ kind: "claim_entailment", attempt: 1, outcome: "ok", claims_sent: 1, claims_kept: 1,
      judgements: [{ id: "c1", verdict: "supported", answers_ask: true, kept: true, missing: false }] });
    expect(JSON.stringify(e.retrieval)).not.toContain("quote states it");              // the free-text reason is not in llm_calls
    expect(o.verificationReasons).toEqual([{ tier: 1, attempt: 1, claim_id: "c1", verdict: "supported", answers_ask: true, kept: true, missing: false, reason: "quote states it" }]);
    expect(rowsOf(o, "answer")[0].retrieval).toMatchObject({ attempt: 1, status: "answered" });
  });
  it("is skipped only when neither claims nor relationships survive stage 1", async () => {
    const verifier = scriptedVerifier();
    const bad = claim({ id: "c1", handle: "S1", text: "Door codes go out at 6:00 AM.", quote_fragments: ["Never send door codes earlier than 6:00 AM"] });   // fails D2
    const o = answerOf(await run(seqModel(out({ claims: [bad] }), out({ claims: [bad] })), verifier));
    expect(verifier.call).not.toHaveBeenCalled();
    expect(o.llmCalls.some((c) => c.purpose === "entailment")).toBe(false);
    expect(o.answer.status).toBe("not_covered");                       // an ask that lost all its claims: server-added `unverified`
    expect(o.answer.not_covered).toEqual([expect.objectContaining({ reason: "unverified" })]);
    const v2 = scriptedVerifier();
    const none = answerOf(await run(seqModel(out({ not_covered: [{ ask_id: "a1", reason: "absent", handle: null, quote_fragments: null }] })), v2));
    expect(v2.call).not.toHaveBeenCalled();
    expect(none.answer.status).toBe("not_covered");
  });
});

describe("verdict policy", () => {
  it("drops partial, unsupported and not-answering claims; keeps only supported + answers_ask", async () => {
    const v = verdicts({ c1: "partial", c2: "unsupported", c3: "notAnswering" });
    const o = answerOf(await run(seqModel(out({ claims: [door, va, gel]  }), out({ claims: [door, va, gel] })), scriptedVerifier(v)));
    expect(o.answer.claims).toEqual([]);
    expect(o.answer.status).toBe("not_covered");
    expect(o.dropped.filter((d) => d.item === "claim").map((d) => [d.id, d.failed[0]])).toEqual(expect.arrayContaining([
      ["c1", "e_partial"], ["c2", "e_unsupported"], ["c3", "e_not_answering"]]));
  });
  it("a claim the verifier left out is unsupported; nothing is kept on a missing verdict", async () => {
    const verifier = scriptedVerifier((i) => ({ claims: i.claims.filter((c) => c.id !== "c2").map((c) => ({ id: c.id, verdict: "supported", answers_ask: true, reason: "ok" })), relationships: [] }));
    const o = answerOf(await run(seqModel(out({ claims: [door, va] }), out({ claims: [door, va] })), verifier));
    expect(o.answer.claims.map((c) => c.id)).toEqual(["c1"]);
    expect(rowsOf(o, "entailment")[0].retrieval).toMatchObject({ missing_claims: 1 });
    // the recorded judgement for the missing id is "unsupported, not answering" (a missing verdict is never read as approval)
    expect((rowsOf(o, "entailment")[0].retrieval as { judgements: object[] }).judgements.find((j) => (j as { id: string }).id === "c2"))
      .toMatchObject({ verdict: "unsupported", answers_ask: false, missing: true, kept: false });
    expect(o.dropped).toContainEqual({ item: "claim", id: "c2", failed: ["e_unsupported"] });
  });
  it("covers an ask through a surviving claim even when another claim of that ask was dropped", async () => {
    const o = answerOf(await run(seqModel(out({ claims: [door, va] })), scriptedVerifier(verdicts({ c2: "partial" }))));   // c2 is not a number/authority claim
    expect(o.answer.claims.map((c) => c.id)).toEqual(["c1"]);
    expect(o.answer.status).toBe("answered");
  });
});

describe("relationships (type_ok)", () => {
  const rel = (type: "contradiction" | "ambiguity" | "complementary"): ModelOutput["relationships"][number] => ({ ask_id: "a1", type, sources: [
    { handle: "S1", quote_fragments: ["the Guest Experience Lead decides whether to cancel the booking"] },
    { handle: "S2", quote_fragments: ["only the Operations Manager can cancel"] }] });
  const keys = ["SOP05#3", "SOP07#3"];
  it("a relationship-only batch still receives entailment, and type_ok true keeps it", async () => {
    const verifier = scriptedVerifier();
    const o = answerOf(await run(seqModel(out({ relationships: [rel("ambiguity")] })), verifier, { keys }));
    expect(verifier.call).toHaveBeenCalledTimes(1);
    const sent = JSON.parse(verifier.call.mock.calls[0][0].user) as EntailmentInput;
    expect(sent.claims).toEqual([]);
    expect(sent.relationships).toEqual([expect.objectContaining({ id: "r1", type: "ambiguity", question_span: SPAN })]);
    expect(sent.relationships[0].sources).toHaveLength(2);
    expect(o.answer.relationships).toEqual([expect.objectContaining({ type: "ambiguity", type_ok: true })]);
    expect(o.answer.status).toBe("answered");
  });
  it("type_ok false drops the relationship (the ask is then uncovered)", async () => {
    const o = answerOf(await run(seqModel(out({ relationships: [rel("complementary")] })), scriptedVerifier(verdicts({}, { r1: false })), { keys }));
    expect(o.answer.relationships).toEqual([]);
    expect(o.answer.status).toBe("not_covered");
    expect(o.dropped).toContainEqual({ item: "relationship", id: "r1", failed: ["type_not_ok"] });
  });
  it("a missing relationship verdict means type not ok", async () => {
    const verifier = scriptedVerifier((i) => ({ claims: [], relationships: i.relationships.slice(1).map((r) => ({ id: r.id, type_ok: true })) }));
    const o = answerOf(await run(seqModel(out({ relationships: [rel("ambiguity")] })), verifier, { keys }));
    expect(o.answer.relationships).toEqual([]);
  });
  it("claims and relationships share one batch", async () => {
    const verifier = scriptedVerifier();
    const o = answerOf(await run(seqModel(out({ claims: [{ ...gel, handle: "S1" }], relationships: [rel("contradiction")] })), verifier, { keys }));
    expect(verifier.call).toHaveBeenCalledTimes(1);
    expect(o.answer.claims).toHaveLength(0);          // the claim only restates a side of the reported conflict, which is shown once in the relationship
    expect(o.answer.relationships).toHaveLength(1);
  });
});

describe("entailment failures are errors, never abstentions", () => {
  const door1 = () => seqModel(out({ claims: [door] }), out({ claims: [door] }));
  const cases: [string, () => ReturnType<typeof scriptedVerifier> | ReturnType<typeof throwingVerifier>, string][] = [
    ["transport failure", () => throwingVerifier(), "transport"],
    ["refusal", () => scriptedVerifier(() => ({ text: "", promptTokens: 1, completionTokens: 1, latencyMs: 1, finishReason: "stop", refusal: "no", model: "scripted-verifier" })), "refusal"],
    ["truncated output", () => scriptedVerifier(() => verifierCall("{", { finishReason: "length" })), "truncated"],
    ["not JSON", () => scriptedVerifier(() => "not json"), "invalid_output"],
    ["schema-invalid (extra key)", () => scriptedVerifier(() => '{"claims":[],"relationships":[],"x":1}'), "invalid_output"],
    ["unknown id", () => scriptedVerifier((i) => ({ ...approveAll(i), claims: [...approveAll(i).claims, { id: "zz", verdict: "supported", answers_ask: true, reason: "x" }] })), "unknown_id"],
    ["duplicate id", () => scriptedVerifier((i) => ({ ...approveAll(i), claims: [...approveAll(i).claims, ...approveAll(i).claims] })), "duplicate_id"],
    ["unknown relationship id", () => scriptedVerifier((i) => ({ ...approveAll(i), relationships: [{ id: "r9", type_ok: true }] })), "unknown_id"],
  ];
  for (const [name, mk, code] of cases) {
    it(`${name} -> error outcome at stage entailment (${code}), the attempt's calls still logged`, async () => {
      const o = await run(door1(), mk());
      expect(o).toMatchObject({ kind: "error", stage: "entailment", code });
      expect(o.llmCalls.some((c) => c.purpose === "answer")).toBe(true);
    });
  }
  it("a verifier that never answers hits the entailment timeout (error, code timeout)", async () => {
    const o = await run(door1(), hangingVerifier() as never, { limits: { entailmentTimeoutMs: 40 } });
    expect(o).toMatchObject({ kind: "error", stage: "entailment", code: "timeout" });
  });
  it("an invalid first-attempt batch is not retried and never regenerates", async () => {
    const model = door1(), verifier = scriptedVerifier(() => "not json");
    await run(model, verifier);
    expect(model.generate).toHaveBeenCalledTimes(1);
    expect(verifier.call).toHaveBeenCalledTimes(1);
  });
  it("does not start the verifier call with too little of the deadline left", async () => {
    const t = { v: 0 };
    const model = seqModel(out({ claims: [door] }));
    const wrapped: ChatModel = { model: model.model, generate: async (r) => { const x = await model.generate(r); t.v += 89_000; return x; } };
    const verifier = scriptedVerifier();
    const o = await run(wrapped, verifier, { now: () => t.v });
    expect(o).toMatchObject({ kind: "error", stage: "deadline" });
    expect(verifier.call).not.toHaveBeenCalled();
  });
});

describe("regeneration (A8: once, with a feedback block)", () => {
  it("an ask that lost all its claims regenerates; the second attempt replaces the first and is entailed again", async () => {
    const model = seqModel(out({ claims: [door] }), out({ claims: [door] }));
    const verifier = scriptedVerifier((i, n) => (n === 0 ? verdicts({ c1: "partial" })(i) : approveAll(i)));
    const o = answerOf(await run(model, verifier));
    expect(model.generate).toHaveBeenCalledTimes(2);
    expect(verifier.call).toHaveBeenCalledTimes(2);                           // one entailment call per answer attempt
    expect(o.answer.status).toBe("answered");
    expect(o.llmCalls.map((c) => c.purpose)).toEqual(["embedding", "answer", "entailment", "answer", "entailment"]);
    expect(rowsOf(o, "answer")[0].retrieval).toMatchObject({ attempt: 1, regeneration: { triggered: true, outcome: "replaced", reasons: expect.arrayContaining(["ask_lost_all_claims", "claim_with_number_failed"]) } });
    expect(rowsOf(o, "answer")[1].retrieval).toMatchObject({ attempt: 2, status: "answered" });
  });
  it("the feedback block lists failed claim ids and reasons, only in the second prompt, and is neutralized data", async () => {
    const model = seqModel(out({ claims: [door] }), out({ claims: [door] }));
    await run(model, scriptedVerifier((i, n) => (n === 0 ? verdicts({ c1: "partial" })(i) : approveAll(i))));
    const [first, second] = model.generate.mock.calls.map((c) => (c[0] as { user: string }).user);
    expect(first).not.toContain("<verification_feedback>");
    expect(second).toMatch(/<verification_feedback>\nclaim c1: entailment:partial - reason for c1\nasks left without any verified claim: a1\n<\/verification_feedback>/);
    expect(second.indexOf("<verification_feedback>")).toBeLessThan(second.indexOf("<employee_question>"));
  });
  it("a stage 1 failure carries its check codes in the feedback", async () => {
    const bad = claim({ id: "c1", handle: "S1", text: "Door codes go out at 6:00 AM.", quote_fragments: ["Never send door codes earlier than 6:00 AM"] });
    const model = seqModel(out({ claims: [bad] }), out({ claims: [door] }));
    const o = answerOf(await run(model, scriptedVerifier()));
    expect(model.generate.mock.calls[1][0].user).toMatch(/claim c1: d2:/);
    expect(o.answer.claims.map((c) => c.id)).toEqual(["c1"]);
  });
  it("after regeneration whatever still fails is dropped, and there is no third attempt", async () => {
    const model = seqModel(out({ claims: [door] }), out({ claims: [door] }));
    const verifier = scriptedVerifier(verdicts({ c1: "unsupported" }));
    const o = answerOf(await run(model, verifier));
    expect(model.generate).toHaveBeenCalledTimes(2);
    expect(verifier.call).toHaveBeenCalledTimes(2);
    expect(o.answer.claims).toEqual([]);
    expect(o.answer.status).toBe("not_covered");
    expect(o.answer.not_covered).toEqual([expect.objectContaining({ reason: "unverified" })]);
  });
  it("triggers on a failed authority claim even though the ask is still covered", async () => {
    const model = seqModel(out({ claims: [va, gel] }), out({ claims: [va, gel] }));
    const o = answerOf(await run(model, scriptedVerifier((i, n) => (n === 0 ? verdicts({ c3: "unsupported" })(i) : approveAll(i)))));
    expect(model.generate).toHaveBeenCalledTimes(2);
    expect(rowsOf(o, "answer")[0].retrieval).toMatchObject({ regeneration: { reasons: expect.arrayContaining(["authority_claim_failed"]) } });
    expect(o.answer.claims.map((c) => c.id)).toEqual(["c2", "c3"]);
  });
  it("triggers on a failed claim that contains a number even though the ask is still covered", async () => {
    const model = seqModel(out({ claims: [door, va] }), out({ claims: [door, va] }));
    const o = answerOf(await run(model, scriptedVerifier((i, n) => (n === 0 ? verdicts({ c1: "partial" })(i) : approveAll(i)))));
    expect(model.generate).toHaveBeenCalledTimes(2);
    expect(rowsOf(o, "answer")[0].retrieval).toMatchObject({ regeneration: { reasons: expect.arrayContaining(["claim_with_number_failed"]) } });
  });
  it("does NOT regenerate when the only failures are non-authority, number-free claims and every ask is covered", async () => {
    const model = seqModel(out({ claims: [door, va] }));
    const o = answerOf(await run(model, scriptedVerifier(verdicts({ c2: "unsupported" }))));
    expect(model.generate).toHaveBeenCalledTimes(1);
    expect(rowsOf(o, "answer")[0].retrieval).not.toHaveProperty("regeneration");
  });
  it("does not regenerate when everything verified", async () => {
    const model = seqModel(out({ claims: [door] }));
    await run(model, scriptedVerifier());
    expect(model.generate).toHaveBeenCalledTimes(1);
  });
  it("claims dropped because the server superseded them by a statement of absence never trigger regeneration", async () => {
    const absence = { ask_id: "a1", reason: "sop_says_not_covered" as const, handle: "S2", quote_fragments: ["The VA never cancels on their own"] };
    const model = seqModel(out({ claims: [door], not_covered: [absence] }));
    const o = answerOf(await run(model, scriptedVerifier(verdicts({ c1: "partial" }))));
    expect(model.generate).toHaveBeenCalledTimes(1);
    expect(o.answer.claims).toEqual([]);
  });
  it("is skipped when fewer than 30 s of the deadline remain; attempt 1's verified result stands and the skip is recorded", async () => {
    const t = { v: 0 };
    const embedder = fakeEmbedder(async () => { t.v += 65_000; return [[0.1, 0.2, 0.3]]; });     // 25 s left after retrieval
    const model = seqModel(out({ claims: [door] }));
    const o = answerOf(await run(model, scriptedVerifier(verdicts({ c1: "partial" })), { embedder, now: () => t.v }));
    expect(model.generate).toHaveBeenCalledTimes(1);
    expect(rowsOf(o, "answer")[0].retrieval).toMatchObject({ regeneration: { triggered: true, outcome: "skipped_deadline" } });
    expect(o.answer.status).toBe("not_covered");
  });
  it("a failed regeneration call keeps the first attempt's verified result and records the failure", async () => {
    const model = seqModel(out({ claims: [door, va] }), new Error("SECRET-PROVIDER-DETAIL boom"));
    const o = answerOf(await run(model, scriptedVerifier(verdicts({ c1: "partial" }))));
    expect(model.generate).toHaveBeenCalledTimes(2);
    expect(o.answer.claims.map((c) => c.id)).toEqual(["c2"]);                  // attempt 1's survivors
    expect(rowsOf(o, "answer")[0].retrieval).toMatchObject({ regeneration: { outcome: "failed", stage: "generation", code: "transport" } });
    expect(JSON.stringify(o.llmCalls)).not.toContain("SECRET-PROVIDER-DETAIL");
  });
  it.each([
    ["unparseable output", { text: "not json" } as Partial<ModelCallResult>, "invalid_output"],
    ["a refusal", { refusal: "no" } as Partial<ModelCallResult>, "refusal"],
    ["a truncated output", { finishReason: "length", text: "{" } as Partial<ModelCallResult>, "truncated"],
  ])("a regeneration that returns %s keeps attempt 1", async (_n, step, code) => {
    const model = seqModel(out({ claims: [door, va] }), step);
    const o = answerOf(await run(model, scriptedVerifier(verdicts({ c1: "partial" }))));
    expect(o.answer.claims.map((c) => c.id)).toEqual(["c2"]);
    expect(rowsOf(o, "answer")[0].retrieval).toMatchObject({ regeneration: { outcome: "failed", code } });
  });
  it("a failed entailment call on the regenerated attempt keeps attempt 1 (a verified result exists; no abstention is created)", async () => {
    const model = seqModel(out({ claims: [door, va] }), out({ claims: [door, va] }));
    const verifier = scriptedVerifier((i, n) => (n === 0 ? verdicts({ c1: "partial" })(i) : "not json"));
    const o = answerOf(await run(model, verifier));
    expect(o.answer.claims.map((c) => c.id)).toEqual(["c2"]);
    expect(rowsOf(o, "answer")[0].retrieval).toMatchObject({ regeneration: { outcome: "failed", stage: "entailment", code: "invalid_output" } });
  });
  it("a successful regeneration replaces attempt 1 outright (no better-than comparison)", async () => {
    const model = seqModel(out({ claims: [door, va] }), out({ claims: [va] }));
    const o = answerOf(await run(model, scriptedVerifier((i, n) => (n === 0 ? verdicts({ c1: "partial" })(i) : approveAll(i)))));
    expect(o.answer.claims.map((c) => c.id)).toEqual(["c2"]);
    expect(rowsOf(o, "answer")[0].retrieval).toMatchObject({ regeneration: { outcome: "replaced" } });
    expect(o.dropped.some((d) => d.id === "c1")).toBe(false);                  // the final result reports attempt 2's drops only
  });
  it("every attempt's judgements are kept privately, tagged with their attempt", async () => {
    const model = seqModel(out({ claims: [door, va] }), out({ claims: [va] }));
    const o = answerOf(await run(model, scriptedVerifier((i, n) => (n === 0 ? verdicts({ c1: "partial" })(i) : approveAll(i)))));
    expect(o.verificationReasons.map((r) => [r.attempt, r.claim_id, r.verdict, r.kept])).toEqual([[1, "c1", "partial", false], [1, "c2", "supported", true], [2, "c2", "supported", true]]);
  });
});

describe("internal reasons", () => {
  it("go to the private reasons list and the in-memory claim record, never to llm_calls rows or the displayed answer fields", async () => {
    const o = answerOf(await run(seqModel(out({ claims: [door] })), scriptedVerifier(() => ({ claims: [{ id: "c1", verdict: "supported", answers_ask: true, reason: "INTERNAL-REASON" }], relationships: [] }))));
    expect(JSON.stringify(o.llmCalls)).not.toContain("INTERNAL-REASON");
    expect(o.verificationReasons).toEqual([expect.objectContaining({ claim_id: "c1", reason: "INTERNAL-REASON", tier: 1, attempt: 1 })]);
    expect(o.answer.claims[0].verification.reason).toBe("INTERNAL-REASON");
    const { verification: _v, ...displayed } = o.answer.claims[0];
    void _v;
    expect(JSON.stringify(displayed)).not.toContain("INTERNAL-REASON");
  });
});
