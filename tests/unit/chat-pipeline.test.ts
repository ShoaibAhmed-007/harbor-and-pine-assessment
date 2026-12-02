import { beforeEach, describe, expect, it } from "vitest";
import { runPipeline, runPipelineWithDeadline, lowConfidenceAnswer } from "@/lib/rag/pipeline";
import { clearNameMaskCache } from "@/lib/rag/masks";
import { DOOR_Q, doorCodeModel, fakeEmbedder, hangingModel, makeUserClient, rawModel, throwingModel } from "./chat-fixtures";
import { emptyOutput } from "./rag-fixtures";
import { scriptedVerifier } from "./verifier-fixtures";

beforeEach(() => clearNameMaskCache());
const run = (over: { user?: ReturnType<typeof makeUserClient>; model?: ReturnType<typeof doorCodeModel>; embedder?: ReturnType<typeof fakeEmbedder>;
  question?: string; limits?: object; deadline?: boolean } = {}) => {
  const user = over.user ?? makeUserClient();
  const model = over.model ?? doorCodeModel();
  const embedder = over.embedder ?? fakeEmbedder();
  const deps = { supabase: user.client, embedder, model, verifier: scriptedVerifier(), limits: over.limits };
  return { user, model, embedder, promise: (over.deadline ? runPipelineWithDeadline : runPipeline)({ question: over.question ?? DOOR_Q }, deps) };
};

describe("pipeline: successful complete run", () => {
  it("retrieves, generates, verifies and returns a verified answer with call logs", async () => {
    const r = run();
    const o = await r.promise;
    expect(o.kind).toBe("answer");
    if (o.kind !== "answer") return;
    expect(o.lowConfidence).toBe(false);
    expect(o.answer.status).toBe("answered");
    expect(o.answer.claims[0]).toMatchObject({ section_key: "SOP01#3", handle: "S1" });
    expect(o.dropped).toEqual([]);
    expect(o.llmCalls.map((c) => [c.purpose, c.tier, c.model])).toEqual([["embedding", null, "fake-embed"], ["answer", 1, "scripted-chat"], ["entailment", 1, "scripted-verifier"]]);
    const ans = o.llmCalls[1];
    expect(ans).toMatchObject({ prompt_tokens: 120, completion_tokens: 40 });
    expect(ans.retrieval).toMatchObject({ gate: { low_confidence: false }, tier2_reason: null, status: "answered", ask_fallback: false });
    expect((ans.retrieval as { results: { section_key: string; via_xref: boolean }[] }).results[0]).toMatchObject({ section_key: "SOP01#3", via_xref: false });
  });
  it("uses only the user-scoped client for retrieval and corpus reads (RLS applies)", async () => {
    const r = run();
    await r.promise;
    // the direct search, plus one document-level search for the top result's cross-references (A6 step 5)
    expect(r.user.rpc.mock.calls.every(([n]) => n === "hybrid_search")).toBe(true);
    expect(r.user.rpc.mock.calls.length).toBeGreaterThanOrEqual(1);
  });
  it("sends the original question, verbatim, to the model inside <employee_question>", async () => {
    const r = run();
    await r.promise;
    expect(r.model.generate.mock.calls[0][0].user).toContain(`<employee_question>${DOOR_Q}</employee_question>`);
  });
  it("caches name masks by corpus version across runs", async () => {
    const user = makeUserClient();
    await runPipeline({ question: DOOR_Q }, { supabase: user.client, embedder: fakeEmbedder(), model: doorCodeModel(), verifier: scriptedVerifier() });
    const after1 = user.from.mock.calls.filter(([t]) => t === "sop_sections").length;
    await runPipeline({ question: DOOR_Q }, { supabase: user.client, embedder: fakeEmbedder(), model: doorCodeModel(), verifier: scriptedVerifier() });
    const after2 = user.from.mock.calls.filter(([t]) => t === "sop_sections").length;
    expect(after1 - (after2 - after1)).toBe(1);   // the first run reads the masks once more than the second (cached by corpus version)
  });
});

describe("pipeline: low-confidence abstention", () => {
  it("abstains without calling the model, preserving the confidence gate", async () => {
    const r = run({ user: makeUserClient({ cosine: 0.05, lexCov: 0.2 }), question: "What is the capital of France?" });
    const o = await r.promise;
    expect(r.model.generate).not.toHaveBeenCalled();
    expect(o.kind).toBe("answer");
    if (o.kind !== "answer") return;
    expect(o.lowConfidence).toBe(true);
    expect(o.answer).toEqual(lowConfidenceAnswer("What is the capital of France?"));
    expect(o.answer.status).toBe("not_covered");
    expect(o.llmCalls.map((c) => c.purpose)).toEqual(["embedding"]);
    expect(o.llmCalls[0].retrieval).toMatchObject({ gate: { low_confidence: true } });      // retrieval metadata is kept
  });
  it("does not read section text or name masks for a low-confidence turn", async () => {
    const r = run({ user: makeUserClient({ cosine: 0.05, lexCov: 0.2 }) });
    await r.promise;
    expect(r.user.from).not.toHaveBeenCalled();
  });
  it("an empty search result is an abstention, not an error", async () => {
    const o = await run({ user: makeUserClient({ hybridKeys: [] }) }).promise;
    expect(o).toMatchObject({ kind: "answer", lowConfidence: true });
  });
});

describe("pipeline: verification outcomes are answers, infrastructure failures are errors", () => {
  it("a reply whose claims all fail verification becomes a not_covered answer with unverified, not an error", async () => {
    const reply = { ...emptyOutput(), asks: [{ id: "a1", question_span: "door code" }],
      claims: [{ id: "c1", ask_id: "a1", kind: "fact", text: "Door codes go out at 6:00 AM.", handle: "S1", quote_fragments: ["Door codes may be sent at 6:00 AM"], actor: null, template_id: null }] };
    const o = await run({ model: rawModel(JSON.stringify(reply)) }).promise;
    expect(o.kind).toBe("answer");
    if (o.kind !== "answer") return;
    expect(o.answer.status).toBe("not_covered");
    expect(o.answer.not_covered[0].reason).toBe("unverified");
    expect(o.llmCalls[1].retrieval).toMatchObject({ drops: { "claim:d2": 1 } });
  });
  const cases: [string, ReturnType<typeof rawModel>, string][] = [
    ["malformed JSON", rawModel("{not json"), "invalid_output"],
    ["schema violation", rawModel(JSON.stringify({ asks: [] })), "invalid_output"],
    ["model-emitted unverified", rawModel(JSON.stringify({ ...emptyOutput(), not_covered: [{ ask_id: "a1", reason: "unverified", handle: null, quote_fragments: null }] })), "invalid_output"],
    ["refusal", rawModel("", { refusal: "I can't help with that" }), "refusal"],
    ["truncation", rawModel("{", { finishReason: "length" }), "truncated"],
    ["provider exception", throwingModel(), "transport"],
  ];
  for (const [name, model, code] of cases) {
    it(`${name} is an error outcome (never a normal not_covered answer)`, async () => {
      const o = await run({ model }).promise;
      expect(o).toMatchObject({ kind: "error", stage: "generation", code });
      expect(JSON.stringify(o)).not.toContain("SECRET-PROVIDER-DETAIL");
      expect(JSON.stringify(o)).not.toContain("not json");              // raw model output never leaves the pipeline
    });
  }
  it("still logs the answer call (with tokens) when generation produced unusable output", async () => {
    const o = await run({ model: rawModel("{not json") }).promise;
    expect(o.kind === "error" && o.llmCalls.map((c) => c.purpose)).toEqual(["embedding", "answer"]);
  });
});

describe("pipeline: retrieval and embedding failures", () => {
  it("embedding failure is an error with an embedding call row", async () => {
    const o = await run({ embedder: fakeEmbedder(async () => { throw new Error("SECRET-PROVIDER-DETAIL 500"); }) }).promise;
    expect(o).toMatchObject({ kind: "error", stage: "embedding", code: "failed" });
    expect(o.kind === "error" && o.llmCalls.map((c) => c.purpose)).toEqual(["embedding"]);
    expect(JSON.stringify(o)).not.toContain("SECRET-PROVIDER-DETAIL");
  });
  it("hybrid_search failure is an error, not an abstention", async () => {
    const o = await run({ user: makeUserClient({ hybridError: true }) }).promise;
    expect(o).toMatchObject({ kind: "error", stage: "retrieval" });
    expect(JSON.stringify(o)).not.toContain("SECRET-PROVIDER-DETAIL");
  });
  it("a failure reading section text or the corpus is an error", async () => {
    expect(await run({ user: makeUserClient({ sectionsError: true }) }).promise).toMatchObject({ kind: "error", stage: "retrieval" });
  });
});

describe("pipeline: timeouts and the overall deadline", () => {
  it("a hung embedder hits the per-call embedding timeout", async () => {
    const t0 = Date.now();
    const o = await run({ embedder: fakeEmbedder(() => new Promise(() => {})), limits: { embedTimeoutMs: 30, deadlineMs: 5000 } }).promise;
    expect(o).toMatchObject({ kind: "error", stage: "embedding", code: "timeout" });
    expect(Date.now() - t0).toBeLessThan(1000);
  });
  it("a hung model hits the per-call answer timeout without waiting for the deadline", async () => {
    const t0 = Date.now();
    const o = await run({ model: hangingModel(), limits: { answerTimeoutMs: 40, deadlineMs: 5000 } }).promise;
    expect(o).toMatchObject({ kind: "error", stage: "generation", code: "timeout" });
    expect(Date.now() - t0).toBeLessThan(1500);
  });
  it("passes the bounded timeout to the model call", async () => {
    const r = run({ limits: { answerTimeoutMs: 1234, deadlineMs: 5000 } });
    await r.promise;
    expect(r.model.generate.mock.calls[0][0].timeoutMs).toBeLessThanOrEqual(1234);
  });
  it("the overall deadline is a hard backstop even when a dependency ignores its own timeout", async () => {
    const stuck = { model: "stuck", embed: () => new Promise<number[][]>(() => {}) };
    const t0 = Date.now();
    const o = await runPipelineWithDeadline({ question: DOOR_Q }, { supabase: makeUserClient().client, embedder: stuck,
      model: doorCodeModel(), verifier: scriptedVerifier(), limits: { deadlineMs: 60, embedTimeoutMs: 60_000, answerTimeoutMs: 60_000 } });
    // Here the outer deadline, the retrieval box and the embedding box all expire at the same instant (each is capped by the
    // remaining deadline), so which one reports first is a scheduler tie. Both are legitimate timeouts; the observable contract is
    // a timeout error outcome (the API maps it to HTTP 504, asserted in chat-handler.test.ts), not the label of the stage.
    expect(o.kind).toBe("error");
    if (o.kind === "error") { expect(o.code).toBe("timeout"); expect(["deadline", "embedding"]).toContain(o.stage); }
    expect(Date.now() - t0).toBeLessThan(1500);
  });
  it("the pipeline works to an internal deadline a little before the hard backstop, so an optional step times out first and the result is a pipeline error with its logged calls, not the bare backstop", async () => {
    const t0 = Date.now();
    const o = await runPipelineWithDeadline({ question: DOOR_Q }, { supabase: makeUserClient().client, embedder: fakeEmbedder(), model: hangingModel(), verifier: scriptedVerifier(),
      limits: { deadlineMs: 4000, answerTimeoutMs: 60_000 } });     // above MIN_ANSWER_BUDGET_MS so the model call starts
    expect(o).toMatchObject({ kind: "error", stage: "generation", code: "timeout" });      // the answer box expired before the backstop
    expect(o.llmCalls.some((c) => c.purpose === "embedding")).toBe(true);                    // the backstop's error carries no calls
    expect(Date.now() - t0).toBeLessThan(8000);     // loose: only proves it did not hang; the stage above is the real assertion
  }, 15_000);
  it("does not start a model call when too little of the deadline remains", async () => {
    const t = { v: 0 };
    const user = makeUserClient();
    const model = doorCodeModel();
    // the clock jumps 89 s during retrieval, leaving 1 s: below the minimum budget for an answer call
    const embedder = fakeEmbedder(async () => { t.v += 89_000; return [[0.1, 0.2, 0.3]]; });
    const o = await runPipeline({ question: DOOR_Q }, { supabase: user.client, embedder, model, verifier: scriptedVerifier(), now: () => t.v });
    expect(o).toMatchObject({ kind: "error", stage: "deadline" });
    expect(model.generate).not.toHaveBeenCalled();
  });
});
