import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { ConfigError, handleChat } from "@/lib/chat/handler";
import { getSession } from "@/lib/chat/sessions";
import { toClientAnswer, toClientCitations } from "@/lib/chat/sanitize";
import { GENERIC_ERROR } from "@/lib/rag/strings";
import { clearNameMaskCache } from "@/lib/rag/masks";
import { DOOR_Q, doorCodeModel, makeAdmin, makeDeps, post } from "./chat-fixtures";
import type { VerifierModel } from "@/lib/rag/verifier";
import { hangingVerifier, scriptedVerifier, throwingVerifier } from "./verifier-fixtures";

// M2 at the API boundary: configuration, errors, persistence of verification, and sanitization of every response.
beforeEach(() => clearNameMaskCache());
const calls = (admin: ReturnType<typeof makeAdmin>, name: string) => admin.rpc.mock.calls.filter(([n]) => n === name);
const finishPayload = (admin: ReturnType<typeof makeAdmin>) => (calls(admin, "finish_turn")[0][1] as { payload: FinishPayload }).payload;
// the shape of the finish_turn payload this file inspects
interface FinishPayload { verification_reasons?: object[]; answer: { claims: object[] } | null; citations: { kind: string; verification: Record<string, unknown> }[]; llm_calls: { purpose: string; retrieval: Record<string, unknown> }[]; status: string; content: string }
const REASON = "INTERNAL-REASON-DO-NOT-SHOW";
const reasoned = () => scriptedVerifier((i) => ({ claims: i.claims.map((c) => ({ id: c.id, verdict: "supported", answers_ask: true, reason: REASON })), relationships: [] }));

describe("configuration", () => {
  it("a missing verifier is a 503 before anything is persisted or any model is called", async () => {
    const model = doorCodeModel();
    const { deps, admin } = makeDeps({ model });
    deps.verifier = () => { throw new ConfigError("verifier model is not configured"); };
    const res = await handleChat(post({ question: DOOR_Q }), deps);
    expect(res.status).toBe(503);
    expect(admin.rpc).not.toHaveBeenCalled();
    expect(model.generate).not.toHaveBeenCalled();
  });
});

describe("entailment failure at the API", () => {
  const scenarios: [string, () => VerifierModel, number, string][] = [
    ["verifier throws", () => throwingVerifier(), 502, "upstream_error"],
    ["verifier returns an unknown id", () => scriptedVerifier((i) => ({ claims: [{ id: "nope", verdict: "supported", answers_ask: true, reason: "r" }], relationships: i.relationships.map((r) => ({ id: r.id, type_ok: true })) })), 502, "upstream_error"],
    ["verifier returns garbage", () => scriptedVerifier(() => "SECRET-VERIFIER-DETAIL not json"), 502, "upstream_error"],
  ];
  for (const [name, mk, status, error] of scenarios) {
    it(`${name}: HTTP ${status}, an 'error' turn is persisted (never not_covered), nothing leaked`, async () => {
      const { deps, admin, logs } = makeDeps({ verifier: mk() });
      const res = await handleChat(post({ question: DOOR_Q }), deps);
      expect(res.status).toBe(status);
      const b = (await res.json()) as Record<string, unknown>;
      expect(b).toMatchObject({ error, message: GENERIC_ERROR, assistant_message_id: "amsg-1" });
      expect(JSON.stringify(b)).not.toContain("SECRET-VERIFIER-DETAIL");
      expect(JSON.stringify(logs)).not.toContain("SECRET-VERIFIER-DETAIL");
      expect(finishPayload(admin)).toMatchObject({ status: "error", content: GENERIC_ERROR, answer: null, citations: [] });
      expect(logs.find((l) => l.event === "chat.turn")?.data).toMatchObject({ stage: "entailment" });
    });
  }
  it("a verifier timeout is HTTP 504", async () => {
    const { deps, admin } = makeDeps({ verifier: hangingVerifier() as never, limits: { entailmentTimeoutMs: 30, deadlineMs: 5000 } });
    const res = await handleChat(post({ question: DOOR_Q }), deps);
    expect(res.status).toBe(504);
    expect(finishPayload(admin).status).toBe("error");
  });
  it("the attempt's answer and (when the verifier replied) entailment calls are still logged on the error turn", async () => {
    const { deps, admin } = makeDeps({ verifier: scriptedVerifier(() => "not json") });
    await handleChat(post({ question: DOOR_Q }), deps);
    expect(finishPayload(admin).llm_calls.map((c: { purpose: string }) => c.purpose)).toEqual(["embedding", "answer", "entailment"]);
    expect(finishPayload(admin).llm_calls[2].retrieval).toMatchObject({ kind: "claim_entailment", outcome: "invalid_output" });
  });
});

describe("persistence and response sanitization", () => {
  it("stores the verification record WITHOUT the reason in citations and llm_calls, and the reason only in the private reasons list", async () => {
    const { deps, admin } = makeDeps({ verifier: reasoned() });
    await handleChat(post({ question: DOOR_Q }), deps);
    const p = finishPayload(admin);
    expect(p.citations[0].verification).toMatchObject({ d1: true, d2: true, d3: true, d5: true, entailment: "supported", answers_ask: true, claim_id: "c1" });
    expect(p.citations[0].verification).not.toHaveProperty("reason");
    expect(JSON.stringify(p.llm_calls)).not.toContain(REASON);
    expect(p.llm_calls.map((c: { purpose: string }) => c.purpose)).toContain("entailment");
    expect(p.verification_reasons).toEqual([{ tier: 1, attempt: 1, claim_id: "c1", verdict: "supported", answers_ask: true, kept: true, missing: false, reason: REASON }]);
    expect(JSON.stringify(p.answer)).not.toContain(REASON);
    expect(p.answer!.claims[0]).not.toHaveProperty("verification");
  });
  it("the HTTP response carries no verification record and no verifier reason", async () => {
    const { deps } = makeDeps({ verifier: reasoned() });
    const res = await handleChat(post({ question: DOOR_Q }), deps);
    const text = JSON.stringify(await res.json());
    expect(text).not.toContain(REASON);
    expect(text).not.toContain('"verification"');
    expect(text).not.toContain('"answers_ask"');
    expect(text).not.toContain('"entailment"');
    expect(text).toContain("Door codes are never sent earlier");
  });
  it("relationship citations record that the type was judged ok", async () => {
    const model = { model: "scripted-chat", generate: vi.fn(async () => ({ text: JSON.stringify({ asks: [{ id: "a1", question_span: "cancel a guest's booking" }], asker_role_claim: false, claims: [],
      relationships: [{ ask_id: "a1", type: "ambiguity", sources: [{ handle: "S1", quote_fragments: ["the Guest Experience Lead decides whether to cancel the booking"] }, { handle: "S2", quote_fragments: ["only the Operations Manager can cancel"] }] }], not_covered: [] }),
      promptTokens: 1, completionTokens: 1, latencyMs: 1, finishReason: "stop", refusal: null, model: "scripted-chat" })) };
    const { deps, admin } = makeDeps({ model, verifier: scriptedVerifier(), user: (await import("./chat-fixtures")).makeUserClient({ hybridKeys: ["SOP05#3", "SOP07#3"] }) });
    const res = await handleChat(post({ question: "Who is allowed to cancel a guest's booking?" }), deps);
    expect(res.status).toBe(200);
    expect(finishPayload(admin).citations.map((c: { kind: string; verification: Record<string, unknown> }) => [c.kind, c.verification.relationship_type, c.verification.type_ok]))
      .toEqual([["relationship", "ambiguity", true], ["relationship", "ambiguity", true]]);
  });
});

describe("sanitizers", () => {
  const stored = {
    asks: [{ id: "a1", question_span: "x" }], asker_role_claim: false, status: "answered", internal_note: "LEAK-1",
    claims: [{ id: "c1", ask_id: "a1", kind: "fact", text: "t", handle: "S1", section_id: "id1", section_key: "SOP01#3", quote_fragments: ["q"], actor: null, template_id: null,
      verification: { d1: true, entailment: "supported", answers_ask: true, reason: REASON }, reason: REASON }],
    relationships: [{ ask_id: "a1", type: "ambiguity", owners: ["O"], recommendation: "r", type_ok: true, reason: REASON,
      sources: [{ handle: "S1", section_id: "id1", section_key: "SOP01#3", quote_fragments: ["q"], verification: { reason: REASON } }] }],
    not_covered: [{ ask_id: "a1", reason: "absent", handle: null, section_id: null, section_key: null, quote_fragments: null, extra: REASON }],
  };
  it("toClientAnswer is an allowlist: unknown and internal fields never pass, displayed fields are untouched", () => {
    const a = toClientAnswer(stored)!;
    expect(JSON.stringify(a)).not.toMatch(/INTERNAL-REASON|LEAK-1|verification|type_ok|answers_ask|entailment/);
    expect(a.claims[0]).toEqual({ id: "c1", ask_id: "a1", kind: "fact", text: "t", handle: "S1", section_id: "id1", section_key: "SOP01#3", quote_fragments: ["q"], actor: null, template_id: null });
    expect(a.not_covered[0].reason).toBe("absent");
    expect(a.relationships[0].type).toBe("ambiguity");
    expect(a.status).toBe("answered");
  });
  it("returns null for null, undefined and malformed answers", () => {
    for (const bad of [null, undefined, {}, "x", [], { ...stored, claims: "no" }]) expect(toClientAnswer(bad)).toBeNull();
  });
  it("toClientCitations keeps only the displayed fields", () => {
    const c = toClientCitations([{ id: "z", section_id: "s", section_key: "k", kind: "claim", quote_fragments: ["q"], ordinal: 1, verification: { reason: REASON }, user_id: "u" }]);
    expect(c).toEqual([{ section_id: "s", section_key: "k", kind: "claim", quote_fragments: ["q"], ordinal: 1 }]);
  });
  it("GET session: never selects citations.verification and sanitizes answers stored before or after M2", async () => {
    const selects: string[] = [];
    const builder = (table: string): unknown => {
      const b: Record<string, unknown> = {};
      for (const m of ["eq", "order", "limit"]) b[m] = () => b;
      b.select = (cols: string) => { selects.push(`${table}:${cols}`); return b; };
      b.maybeSingle = async () => ({ data: { id: "s1", title: "t", created_at: "c", updated_at: "u" }, error: null });
      b.then = (res: (v: unknown) => unknown) => Promise.resolve({ data: [
        { id: "m1", role: "assistant", content: "x", status: "answered", answer: stored, created_at: "c", citations: [
          { id: "k2", section_id: "id1", section_key: "SOP01#3", kind: "claim", quote_fragments: ["q"], ordinal: 2 }, { id: "k1", section_id: "id1", section_key: "SOP01#3", kind: "claim", quote_fragments: ["q"], ordinal: 1 }] },
        { id: "m0", role: "assistant", content: GENERIC_ERROR, status: "error", answer: null, created_at: "c", citations: [] }], error: null }).then(res);
      return b;
    };
    const client = { from: (t: string) => builder(t) } as unknown as SupabaseClient;
    const s = await getSession(client, "s1");
    expect(selects.join("|")).not.toContain("verification");
    expect(JSON.stringify(s)).not.toMatch(/INTERNAL-REASON|LEAK-1|verification/);
    const [m1, m0] = s!.messages as { answer: unknown; citations: { ordinal: number }[] }[];
    expect(m1.citations.map((c) => c.ordinal)).toEqual([1, 2]);
    expect(m1.answer).toMatchObject({ status: "answered" });
    expect(m0.answer).toBeNull();
  });
});
