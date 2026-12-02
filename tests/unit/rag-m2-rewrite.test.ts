import { beforeEach, describe, expect, it, vi } from "vitest";
import { runPipeline } from "@/lib/rag/pipeline";
import { clearNameMaskCache } from "@/lib/rag/masks";
import { MAX_HISTORY_CHARS, REWRITE_MAX_OUTPUT_TOKENS, REWRITE_SYSTEM_PROMPT, buildRewriteInput, rewriteJsonSchema, rewriteQuery } from "@/lib/rag/rewrite";
import { handleChat } from "@/lib/chat/handler";
import type { ChatModel, ModelCallResult } from "@/lib/rag/generate";
import type { ModelOutput } from "@/lib/rag/schema";
import { DOOR_Q, fakeEmbedder, makeDeps, makeUserClient, post } from "./chat-fixtures";
import { makeCorpusClient } from "./corpus-client";
import { ask, claim, emptyOutput } from "./rag-fixtures";
import { scriptedVerifier, verifierCall } from "./verifier-fixtures";

// A6 step 1: query rewrite for follow-ups (verifier model, temperature 0, 6 s, raw question on any failure).
beforeEach(() => clearNameMaskCache());
const FOLLOWUP = "What about for the Riverside Duplex?";
const REWRITTEN = "What is the earliest time a door code can be sent for the Riverside Duplex?";
const history = [
  { role: "user" as const, content: "When can I send a door code?" },
  { role: "assistant" as const, content: "Never send door codes earlier than 12:00 PM on the arrival day." },
];
const door = claim({ id: "c1", handle: "S1", text: "Door codes are never sent earlier than 12:00 PM on the arrival day.", quote_fragments: ["Never send door codes earlier than 12:00 PM on the arrival day"] });
const model = (output: ModelOutput): ChatModel & { generate: ReturnType<typeof vi.fn> } => ({ model: "scripted-chat", generate: vi.fn(async () => ({ text: JSON.stringify(output), promptTokens: 1, completionTokens: 1,
  latencyMs: 1, finishReason: "stop", refusal: null, model: "scripted-chat" }) as ModelCallResult) });
const answerOut = (span: string) => ({ ...emptyOutput(), asks: [ask("a1", span)], claims: [door] });
const T2_OFF = { bandMaxSim: 0.45, maxTokens: 1 };
const go = (o: { history?: typeof history; verifier?: ReturnType<typeof scriptedVerifier>; model?: ReturnType<typeof model>; limits?: object; question?: string }) => {
  const c = makeCorpusClient({ directKeys: ["SOP01#3"] });
  const embedder = fakeEmbedder();
  const verifier = o.verifier ?? scriptedVerifier(undefined, () => JSON.stringify({ standalone_query: REWRITTEN }));
  const m = o.model ?? model(answerOut("earliest time a door code can be sent"));
  return { c, embedder, verifier, m, promise: runPipeline({ question: o.question ?? FOLLOWUP, history: o.history }, { supabase: c.client, embedder, model: m, verifier, tier2: T2_OFF, limits: o.limits as never }) };
};

describe("rewrite request", () => {
  it("is skipped without history (a new conversation): no verifier call, raw question embedded, no rewrite row", async () => {
    const r = go({ question: DOOR_Q });
    const o = await r.promise;
    expect(r.verifier.rewriteCalls).toHaveLength(0);
    expect(r.embedder.embed).toHaveBeenCalledWith([DOOR_Q]);
    expect(o.llmCalls.some((c) => c.purpose === "rewrite")).toBe(false);
  });
  it("uses the verifier model with a strict schema, a 6 s timeout and a token cap, and sends the latest question verbatim", async () => {
    const r = go({ history });
    await r.promise;
    expect(r.verifier.rewriteCalls).toHaveLength(1);
    const req = r.verifier.rewriteCalls[0];
    expect(req).toMatchObject({ system: REWRITE_SYSTEM_PROMPT, schemaName: "standalone_query", maxOutputTokens: REWRITE_MAX_OUTPUT_TOKENS });
    expect(req.timeoutMs).toBeLessThanOrEqual(6000);
    expect(req.schema).toEqual(rewriteJsonSchema());
    expect(JSON.parse(req.user)).toEqual({ history, latest_question: FOLLOWUP });
  });
  it("the schema is strict: one required string, nothing else", () => {
    expect(rewriteJsonSchema()).toMatchObject({ type: "object", additionalProperties: false, required: ["standalone_query"], properties: { standalone_query: { type: "string" } } });
  });
  it("sends only the last 4 messages, each truncated, oldest first", () => {
    const six = Array.from({ length: 6 }, (_, i) => ({ role: (i % 2 ? "assistant" : "user") as "user" | "assistant", content: `m${i}${"x".repeat(900)}` }));
    const sent = JSON.parse(buildRewriteInput(six, "Q")) as { history: { content: string }[] };
    expect(sent.history.map((h) => h.content.slice(0, 2))).toEqual(["m2", "m3", "m4", "m5"]);
    expect(sent.history.every((h) => h.content.length === MAX_HISTORY_CHARS)).toBe(true);
  });
  it("makes at most one rewrite call per turn, even when the answer is regenerated", async () => {
    const bad = claim({ id: "c1", handle: "S1", text: "Door codes go out at 6:00 AM.", quote_fragments: ["Never send door codes earlier than 6:00 AM"] });
    const r = go({ history, model: model({ ...emptyOutput(), asks: [ask("a1", "earliest time a door code can be sent")], claims: [bad] }) });
    await r.promise;
    expect(r.m.generate.mock.calls.length).toBeGreaterThanOrEqual(2);          // regeneration happened
    expect(r.verifier.rewriteCalls).toHaveLength(1);
  });
});

describe("what the rewrite is used for", () => {
  it("feeds embedding and keyword search, and the answer prompt's <resolved_query>; the employee question stays verbatim", async () => {
    const r = go({ history });
    const o = await r.promise;
    expect(r.embedder.embed).toHaveBeenCalledWith([REWRITTEN]);
    expect(r.c.rpc.mock.calls[0][1]).toMatchObject({ query_text: REWRITTEN });
    const prompt = (r.m.generate.mock.calls[0][0] as { user: string }).user;
    expect(prompt).toContain(`<resolved_query>${REWRITTEN}</resolved_query>`);
    expect(prompt).toContain(`<employee_question>${FOLLOWUP}</employee_question>`);
    expect(o.kind).toBe("answer");
  });
  it("is never displayed and never counts as the employee's words: a span copied from the rewrite is rejected (1.1-C2)", async () => {
    const r = go({ history, model: model(answerOut("earliest time a door code can be sent for the Riverside Duplex")) });   // only in the rewrite
    const o = await r.promise;
    if (o.kind !== "answer") throw new Error("expected an answer");
    expect(o.answer.asks).toEqual([{ id: "a1", question_span: FOLLOWUP }]);        // the single-ask fallback uses the RAW question
    expect(JSON.stringify(o.answer)).not.toContain("earliest time a door code can be sent for the Riverside Duplex");
  });
  it("logs a rewrite row with both queries' provenance: the standalone query is stored there, the raw question is the user message", async () => {
    const o = await go({ history }).promise;
    const row = o.llmCalls.find((c) => c.purpose === "rewrite")!;
    expect(row).toMatchObject({ tier: null, model: "scripted-verifier", retrieval: { kind: "rewrite", outcome: "ok", history_messages: 2, resolved_query: REWRITTEN } });
    expect(o.llmCalls.map((c) => c.purpose)).toEqual(["rewrite", "embedding", "answer", "entailment"]);   // before retrieval
  });
});

describe("any rewrite failure uses the raw question", () => {
  const cases: [string, ReturnType<typeof scriptedVerifier>, string][] = [
    ["a provider exception", scriptedVerifier(undefined, () => { throw new Error("SECRET-DETAIL"); }), "transport"],
    ["a refusal", scriptedVerifier(undefined, () => verifierCall("", { refusal: "no" })), "refusal"],
    ["a truncated output", scriptedVerifier(undefined, () => verifierCall("{", { finishReason: "length" })), "truncated"],
    ["non-JSON", scriptedVerifier(undefined, () => "plain text"), "invalid_output"],
    ["the wrong shape", scriptedVerifier(undefined, () => JSON.stringify({ query: "x" })), "invalid_output"],
    ["an empty rewrite", scriptedVerifier(undefined, () => JSON.stringify({ standalone_query: "   " })), "invalid_output"],
    ["an over-long rewrite", scriptedVerifier(undefined, () => JSON.stringify({ standalone_query: "q".repeat(1001) })), "invalid_output"],
  ];
  for (const [name, verifier, outcome] of cases) {
    it(`${name}: raw question embedded and searched, no <resolved_query>, still answered, outcome ${outcome}`, async () => {
      const r = go({ history, verifier });
      const o = await r.promise;
      expect(r.embedder.embed).toHaveBeenCalledWith([FOLLOWUP]);
      expect((r.m.generate.mock.calls[0][0] as { user: string }).user).not.toContain("<resolved_query>");
      expect(o.kind).toBe("answer");
      expect(o.llmCalls.find((c) => c.purpose === "rewrite")!.retrieval).toMatchObject({ kind: "rewrite", outcome });
      expect(JSON.stringify(o.llmCalls)).not.toContain("SECRET-DETAIL");
    });
  }
  it("a rewrite that never answers is cut off at its own timeout (the rest of the turn proceeds on the raw question)", async () => {
    const t0 = Date.now();
    const r = go({ history, verifier: scriptedVerifier(undefined, () => new Promise<string>(() => {})), limits: { rewriteTimeoutMs: 40 } });
    const o = await r.promise;
    expect(Date.now() - t0).toBeLessThan(2000);
    expect(o.llmCalls.find((c) => c.purpose === "rewrite")!.retrieval).toMatchObject({ outcome: "timeout" });
    expect(r.embedder.embed).toHaveBeenCalledWith([FOLLOWUP]);
  });
});

describe("history in the chat handler", () => {
  const msgs = [   // newest first, as the database returns them
    { id: "umsg-1", role: "user", content: FOLLOWUP, status: null, created_at: "2020-01-01T00:00:00Z" },
    { id: "a2", role: "assistant", content: GENERIC("boom"), status: "error" },
    { id: "u2", role: "user", content: "second question", status: null },
    { id: "a1", role: "assistant", content: "first answer", status: "answered" },
    { id: "u1", role: "user", content: "first question", status: null },
  ];
  function GENERIC(s: string) { return s; }
  it("passes the last prior messages (not the current one, not errors), oldest first, to the rewrite", async () => {
    const verifier = scriptedVerifier(undefined, () => JSON.stringify({ standalone_query: REWRITTEN }));
    const { deps } = makeDeps({ verifier, user: makeUserClient({ messagesData: msgs, hybridKeys: ["SOP01#3"] }) });
    const res = await handleChat(post({ question: FOLLOWUP, session_id: "33333333-3333-4333-8333-333333333333" }), deps);
    expect(res.status).toBe(200);
    expect(JSON.parse(verifier.rewriteCalls[0].user)).toEqual({ latest_question: FOLLOWUP, history: [
      { role: "user", content: "first question" }, { role: "assistant", content: "first answer" }, { role: "user", content: "second question" }] });
  });
  it("a new conversation has no history, so no rewrite call", async () => {
    const verifier = scriptedVerifier();
    const { deps } = makeDeps({ verifier });
    await handleChat(post({ question: DOOR_Q }), deps);
    expect(verifier.rewriteCalls).toHaveLength(0);
  });
  it("an existing session whose history cannot be read simply gets no rewrite (the raw question is used)", async () => {
    const verifier = scriptedVerifier();
    const { deps } = makeDeps({ verifier, user: makeUserClient({ historyReadError: true, messagesData: msgs, hybridKeys: ["SOP01#3"] }) });
    const res = await handleChat(post({ question: FOLLOWUP, session_id: "33333333-3333-4333-8333-333333333333" }), deps);
    expect(res.status).toBe(200);
    expect(verifier.rewriteCalls).toHaveLength(0);
  });
  it("persists the rewrite call in llm_calls with purpose 'rewrite'", async () => {
    const { deps, admin } = makeDeps({ verifier: scriptedVerifier(), user: makeUserClient({ messagesData: msgs, hybridKeys: ["SOP01#3"] }) });
    await handleChat(post({ question: FOLLOWUP, session_id: "33333333-3333-4333-8333-333333333333" }), deps);
    const fp = (admin.rpc.mock.calls.find(([n]) => n === "finish_turn")![1] as { payload: { llm_calls: { purpose: string }[] } }).payload;
    expect(fp.llm_calls.map((c) => c.purpose)).toContain("rewrite");
  });
});

describe("rewriteQuery in isolation", () => {
  it("normalizes whitespace and never throws", async () => {
    expect(await rewriteQuery(scriptedVerifier(undefined, () => JSON.stringify({ standalone_query: "  a \n b  " })), history, "q")).toMatchObject({ ok: true, query: "a b" });
    expect(await rewriteQuery({ model: "m", call: async () => { throw new Error("x"); } }, history, "q")).toMatchObject({ ok: false, failure: "transport" });
  });
});
