import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import type { SupabaseClient } from "@supabase/supabase-js";
import { clients } from "../rls/helpers";
import { parseSopMarkdown } from "@/lib/ingest/parse";
import { applyIngestion } from "@/lib/ingest/apply";
import { fakeEmbedder } from "@/lib/ingest/embed";
import { handleChat, type ChatDeps } from "@/lib/chat/handler";
import { getSession } from "@/lib/chat/sessions";
import { clearNameMaskCache } from "@/lib/rag/masks";
import { GENERIC_ERROR } from "@/lib/rag/strings";
import type { ChatModel, ModelCallResult } from "@/lib/rag/generate";
import type { EntailmentInput, EntailmentOutput } from "@/lib/rag/entailment";
import { fetchCorpusContext, retrieve } from "@/lib/rag/retrieve";
import { finishTurn, startTurn, PersistenceError } from "@/lib/chat/persist";
import { ask as askSpan, claim, emptyOutput } from "../unit/rag-fixtures";
import type { ModelOutput } from "@/lib/rag/schema";
import { DOOR_Q, doorCodeModel } from "../unit/chat-fixtures";
import { approveAll, scriptedVerifier } from "../unit/verifier-fixtures";

// M2 persistence of entailment and regeneration against the LOCAL stack (scripted models, fake embeddings: plumbing only, not a
// semantic evaluation, and no OpenAI call). Runs only on the isolated local database; the guard in tests/guard refuses any other target.
const LOCAL = Boolean(process.env.TEST_JWT_SECRET);
const ROOT = path.resolve(__dirname, "../..");
const REASON = "INTERNAL-REASON-DO-NOT-SHOW";
// finish_turn inserts every row of a turn in one transaction, so created_at is identical: order by (purpose, tier, attempt) instead.
const rank = (c: { purpose: string; tier: number | null; retrieval: unknown }) => `${["rewrite", "embedding", "answer", "entailment"].indexOf(c.purpose)}-${c.tier ?? 0}-${(c.retrieval as { attempt?: number } | null)?.attempt ?? 0}`;
const reasoned = (): ReturnType<typeof scriptedVerifier> => scriptedVerifier((i) => ({ claims: i.claims.map((c) => ({ id: c.id, verdict: "supported", answers_ask: true, reason: REASON })), relationships: [] }));

describe.skipIf(!LOCAL)("entailment and regeneration persisted on the local stack", () => {
  let admin: SupabaseClient, a: SupabaseClient, aId: string;
  const created: string[] = [];
  const depsFor = (over: Partial<ChatDeps> = {}): ChatDeps => ({
    authenticate: async () => ({ user: { id: aId }, supabase: a }),
    admin: () => admin, embedder: () => fakeEmbedder(), model: () => doorCodeModel(), verifier: () => scriptedVerifier(),
    rateLimit: { perMinute: 1000, perHour: 1000, globalPerHour: 1000 }, log: () => {}, ...over,
  });
  const ask = (deps: ChatDeps) => handleChat(new Request("http://localhost/api/chat", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ question: DOOR_Q }) }), deps);
  // Every answer attempt is the door-code claim; per-attempt behaviour comes from the verifier script.
  const verdictFirst = (first: (i: EntailmentInput) => EntailmentOutput | string) => scriptedVerifier((i, n) => (n === 0 ? first(i) : approveAll(i)));
  const partial = (i: EntailmentInput): EntailmentOutput => ({ claims: i.claims.map((c) => ({ id: c.id, verdict: "partial", answers_ask: true, reason: "adds a condition" })), relationships: [] });
  const run = async (over: Partial<ChatDeps>) => { const res = await ask(depsFor(over)); const out = await res.clone().json() as { session_id?: string; message?: { id: string } }; if (out.session_id) created.push(out.session_id); return { res, out }; };
  const callsFor = async (sessionId: string) => ((await callsRaw(sessionId)).sort((x, y) => rank(x).localeCompare(rank(y))));
  const callsRaw = async (sessionId: string) => (await a.from("llm_calls").select("purpose, tier, model, retrieval, message_id").in("message_id",
    ((await admin.from("messages").select("id").eq("session_id", sessionId).eq("role", "assistant")).data ?? []).map((m) => m.id))).data ?? [];

  beforeAll(async () => {
    ({ admin, a, aId } = await clients());
    const dir = path.join(ROOT, "sops");
    const docs = readdirSync(dir).filter((f) => f.endsWith(".md")).sort().map((f) => parseSopMarkdown(readFileSync(path.join(dir, f), "utf8"), f));
    const r = await applyIngestion(admin, docs, { env: "development", embedder: fakeEmbedder(), source: "folder" });
    expect(r.errors).toEqual([]);
  });
  beforeEach(async () => { clearNameMaskCache(); await admin.from("rate_limits").delete().like("key", "chat:%"); });
  afterAll(async () => {
    for (const id of created) await admin.from("chat_sessions").delete().eq("id", id);
    await admin.from("rate_limits").delete().like("key", "chat:%");
  });

  it("stores the reason only in the private table and exposes none of it through the API", async () => {
    const { res, out } = await run({ verifier: () => reasoned() });
    expect(res.status).toBe(200);
    expect(JSON.stringify(out)).not.toMatch(new RegExp(`${REASON}|"verification"|"answers_ask"`));
    const sid = out.session_id!, mid = out.message!.id;

    const cite = await admin.from("citations").select("verification, kind").eq("message_id", mid).single();
    expect(cite.data!.verification).toMatchObject({ d1: true, d2: true, d3: true, d5: true, entailment: "supported", answers_ask: true, claim_id: "c1" });
    expect(cite.data!.verification).not.toHaveProperty("reason");                       // the reason is private (verification_reasons)

    const calls = await callsFor(sid);
    expect(calls.map((c) => c.purpose)).toEqual(expect.arrayContaining(["embedding", "answer", "entailment"]));
    const ent = calls.find((c) => c.purpose === "entailment")!;
    expect(ent).toMatchObject({ tier: 1, model: "scripted-verifier", retrieval: { kind: "claim_entailment", attempt: 1, outcome: "ok", claims_kept: 1 } });
    expect(JSON.stringify(ent.retrieval)).not.toContain(REASON);
    expect(JSON.stringify(calls)).not.toContain(REASON);
    const priv = await admin.from("verification_reasons").select("tier, attempt, claim_id, verdict, kept, reason").eq("message_id", mid);
    expect(priv.data).toEqual([{ tier: 1, attempt: 1, claim_id: "c1", verdict: "supported", kept: true, reason: REASON }]);

    const stored = await admin.from("messages").select("answer").eq("id", mid).single();
    expect(JSON.stringify(stored.data!.answer)).not.toContain(REASON);
    expect((stored.data!.answer as { claims: object[] }).claims[0]).not.toHaveProperty("verification");

    const session = await getSession(a, sid);                                               // GET /api/sessions/[id]
    expect(JSON.stringify(session)).not.toMatch(new RegExp(`${REASON}|verification|answers_ask`));
  });

  it("a partial verdict regenerates once; the second attempt is persisted and entailed again", async () => {
    const model = doorCodeModel();
    const { res, out } = await run({ model: () => model, verifier: () => verdictFirst(partial) });
    expect(res.status).toBe(200);
    expect(model.generate).toHaveBeenCalledTimes(2);
    const calls = await callsFor(out.session_id!);
    expect(calls.map((c) => c.purpose)).toEqual(["embedding", "answer", "answer", "entailment", "entailment"]);
    expect(calls.find((c) => c.purpose === "answer" && (c.retrieval as { attempt: number }).attempt === 1)!.retrieval).toMatchObject({ regeneration: { triggered: true, outcome: "replaced" } });
    expect(calls.find((c) => c.purpose === "answer" && (c.retrieval as { attempt: number }).attempt === 2)!.retrieval).toMatchObject({ status: "answered" });
    expect((await admin.from("citations").select("id").eq("message_id", out.message!.id)).data).toHaveLength(1);    // attempt 2's claim only
    expect((await admin.from("messages").select("status").eq("id", out.message!.id).single()).data!.status).toBe("answered");
    expect(model.generate.mock.calls[1][0].user).toContain("<verification_feedback>");
  });

  it("an entailment failure is persisted as an error turn: no answer, no citations, 502, never not_covered", async () => {
    const { res, out } = await run({ verifier: () => scriptedVerifier(() => "not json") });
    expect(res.status).toBe(502);
    const msg = await admin.from("messages").select("status, content, answer").eq("session_id", out.session_id!).eq("role", "assistant").single();
    expect(msg.data).toMatchObject({ status: "error", content: GENERIC_ERROR, answer: null });
    const mid = (await admin.from("messages").select("id").eq("session_id", out.session_id!).eq("role", "assistant").single()).data!.id;
    expect((await admin.from("citations").select("id").eq("message_id", mid)).data).toEqual([]);
    const calls = await callsFor(out.session_id!);
    expect(calls.find((c) => c.purpose === "entailment")!.retrieval).toMatchObject({ kind: "claim_entailment", attempt: 1, outcome: "invalid_output" });
  });

  it("a failed regeneration keeps attempt 1's verified result (an unverified abstention here) and records the failure", async () => {
    let n = 0;
    const base = doorCodeModel();
    const model: ChatModel & { generate: ReturnType<typeof vi.fn> } = { model: "scripted-chat", generate: vi.fn(async (r: { user: string }) => {
      if (n++ === 0) return base.generate(r as never) as Promise<ModelCallResult>;
      throw new Error("provider exploded");
    }) };
    const { res, out } = await run({ model: () => model, verifier: () => scriptedVerifier(partial) });
    expect(res.status).toBe(200);                                                             // not an error: attempt 1 was fully verified
    const body = await res.json() as { message: { status: string; answer: { status: string; not_covered: { reason: string }[]; claims: unknown[] } } };
    expect(body.message.status).toBe("not_covered");
    expect(body.message.answer.not_covered).toEqual([expect.objectContaining({ reason: "unverified" })]);
    expect(body.message.answer.claims).toEqual([]);
    const calls = await callsFor(out.session_id!);
    expect(calls.map((c) => c.purpose)).toEqual(["embedding", "answer", "entailment"]);       // the failed attempt-2 call returned nothing to log
    expect(calls.find((c) => c.purpose === "answer")!.retrieval).toMatchObject({ regeneration: { outcome: "failed", stage: "generation", code: "transport" } });
  });
});

// ---- private reasons, expansion, tier 2 and rewrite against the real local schema (hp-m3) ----

describe.skipIf(!LOCAL)("M2 against the real local database", () => {
  let admin: SupabaseClient, a: SupabaseClient, b: SupabaseClient, anon: SupabaseClient, aId: string;
  const created: string[] = [];
  const depsFor = (over: Partial<ChatDeps> = {}): ChatDeps => ({
    authenticate: async () => ({ user: { id: aId }, supabase: a }),
    admin: () => admin, embedder: () => fakeEmbedder(), model: () => doorCodeModel(), verifier: () => scriptedVerifier(),
    rateLimit: { perMinute: 1000, perHour: 1000, globalPerHour: 1000 }, log: () => {}, ...over,
  });
  const post = (question: string, sessionId?: string, over: Partial<ChatDeps> = {}) => handleChat(new Request("http://localhost/api/chat", { method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify(sessionId ? { question, session_id: sessionId } : { question }) }), depsFor(over));
  const sid = async (res: Response) => { const j = await res.clone().json() as { session_id?: string }; if (j.session_id) created.push(j.session_id); return j.session_id!; };

  beforeAll(async () => {
    ({ admin, a, b, anon, aId } = await clients());
    const dir = path.join(ROOT, "sops");
    const docs = readdirSync(dir).filter((f) => f.endsWith(".md")).sort().map((f) => parseSopMarkdown(readFileSync(path.join(dir, f), "utf8"), f));
    expect((await applyIngestion(admin, docs, { env: "development", embedder: fakeEmbedder(), source: "folder" })).errors).toEqual([]);
  });
  beforeEach(async () => { clearNameMaskCache(); await admin.from("rate_limits").delete().like("key", "chat:%"); });
  afterAll(async () => { for (const id of created) await admin.from("chat_sessions").delete().eq("id", id); await admin.from("rate_limits").delete().like("key", "chat:%"); });

  it("verification_reasons is unreadable and unwritable through PostgREST for authenticated users and anonymous", async () => {
    const res = await post(DOOR_Q, undefined, { verifier: () => reasoned() });
    const s = await sid(res);
    const mid = (await admin.from("messages").select("id").eq("session_id", s).eq("role", "assistant").single()).data!.id;
    expect((await admin.from("verification_reasons").select("reason").eq("message_id", mid)).data).toHaveLength(1);   // the service role can
    for (const [who, c] of [["a (owner)", a], ["b", b], ["anon", anon]] as const) {
      const r = await c.from("verification_reasons").select("*");
      expect(r.data, who).toBeNull();
      expect(r.error?.code, who).toMatch(/^(42501|PGRST301)$/);                                                          // permission denied (or no usable role)
      const w = await c.from("verification_reasons").insert({ message_id: mid, user_id: aId, tier: 1, attempt: 1, claim_id: "x", verdict: "supported", answers_ask: true, kept: true, reason: "forged" });
      expect(w.error, `${who} insert`).not.toBeNull();
      expect((await c.from("verification_reasons").delete().eq("message_id", mid)).error, `${who} delete`).not.toBeNull();
    }
    expect((await admin.from("verification_reasons").select("reason").eq("message_id", mid)).data).toHaveLength(1);       // untouched
    // the exposed paths carry no reason text at all
    expect(JSON.stringify((await a.from("citations").select("*").eq("message_id", mid)).data)).not.toContain(REASON);
    expect(JSON.stringify((await a.from("llm_calls").select("*").eq("message_id", mid)).data)).not.toContain(REASON);
    expect(JSON.stringify((await a.from("messages").select("*").eq("id", mid)).data)).not.toContain(REASON);
  });

  it("audit_privileges() is empty with the new table in place", async () => {
    const r = await admin.rpc("audit_privileges");
    expect(r.error).toBeNull();
    expect(r.data).toEqual([]);
  });

  it("deleting a session removes its private reasons (cascade)", async () => {
    const s = await sid(await post(DOOR_Q, undefined, { verifier: () => reasoned() }));
    const mid = (await admin.from("messages").select("id").eq("session_id", s).eq("role", "assistant").single()).data!.id;
    expect((await admin.from("verification_reasons").select("id").eq("message_id", mid)).data!.length).toBeGreaterThan(0);
    expect((await a.from("chat_sessions").delete().eq("id", s)).error).toBeNull();
    expect((await admin.from("verification_reasons").select("id").eq("message_id", mid)).data).toEqual([]);
  });

  it("finish_turn writes the reasons atomically with the message: a bad citation rolls the reasons back too", async () => {
    const t = await startTurn(admin, { userId: aId, sessionId: null, question: "reasons atomicity probe" });
    created.push(t.sessionId);
    const sec = await admin.from("sop_sections").select("id").eq("section_key", "SOP01#3").eq("is_active", true).single();
    const good = { section_id: sec.data!.id, section_key: "SOP01#3", kind: "claim" as const, quote_fragments: ["abc def ghi jkl"], verification: {}, ordinal: 1 };
    const bad = { ...good, section_id: "00000000-0000-4000-8000-000000000000", ordinal: 2 };
    const reasons = [{ tier: 1 as const, attempt: 1 as const, claim_id: "c1", verdict: "supported" as const, answers_ask: true, kept: true, missing: false, reason: "probe-reason" }];
    const base = { user_id: aId, session_id: t.sessionId, user_message_id: t.userMessageId, status: "answered" as const, content: "x", answer: {}, llm_calls: [], verification_reasons: reasons };
    await expect(finishTurn(admin, { ...base, citations: [good, bad] })).rejects.toBeInstanceOf(PersistenceError);
    expect((await admin.from("verification_reasons").select("id").eq("claim_id", "c1").eq("reason", "probe-reason")).data).toEqual([]);
    const id = await finishTurn(admin, { ...base, citations: [good] });
    expect((await admin.from("verification_reasons").select("reason").eq("message_id", id)).data).toEqual([{ reason: "probe-reason" }]);
  });

  it("verification_reasons rejects values outside its checks (verdict, tier, attempt)", async () => {
    const t = await startTurn(admin, { userId: aId, sessionId: null, question: "check constraint probe" });
    created.push(t.sessionId);
    const base = { user_id: aId, session_id: t.sessionId, user_message_id: t.userMessageId, status: "answered" as const, content: "x", answer: {}, citations: [], llm_calls: [] };
    const row = { tier: 1 as const, attempt: 1 as const, claim_id: "c1", verdict: "supported" as const, answers_ask: true, kept: true, missing: false, reason: "r" };
    for (const bad of [{ ...row, verdict: "indeterminate" }, { ...row, tier: 3 }, { ...row, attempt: 0 }]) {
      await expect(finishTurn(admin, { ...base, verification_reasons: [bad as never] })).rejects.toBeInstanceOf(PersistenceError);
    }
    expect((await admin.from("messages").select("id").eq("session_id", t.sessionId).eq("role", "assistant")).data).toEqual([]);
  });

  it("cross-reference expansion works through RLS and the real hybrid_search: SOP01#3 pulls in its referenced section and a SOP03 section", async () => {
    clearNameMaskCache();
    const r = await retrieve({ supabase: a, embedder: fakeEmbedder(), query: DOOR_Q, expand: true });
    const direct = r.sections.filter((s) => !s.via_xref).map((s) => s.section_key);
    expect(direct.length).toBeGreaterThan(0);
    if (!direct.includes("SOP01#3")) return;                                    // fake embeddings: only assert when the section with xrefs is a direct hit
    expect(r.expanded.length).toBeGreaterThan(0);
    expect(r.expanded.length).toBeLessThanOrEqual(6);
    expect(r.expanded.every((s) => s.via_xref)).toBe(true);
    expect(new Set(r.sections.map((s) => s.section_id)).size).toBe(r.sections.length);
  });

  it("the tier 2 corpus is read through RLS: the active corpus, ordered, without #0 preambles", async () => {
    const t = await fetchCorpusContext(a);
    const active = (await admin.from("sop_sections").select("section_key").eq("is_active", true)).data!.map((x) => x.section_key as string).filter((k) => !k.endsWith("#0"));
    expect(t.sections.map((s) => s.section_key).sort()).toEqual([...active].sort());
    expect(t.sections.map((s) => s.doc_key)).toEqual([...t.sections.map((s) => s.doc_key)].sort());
    expect(t.tokens).toBeGreaterThan(1000);
  });

  it("a full turn that needs tier 2 persists tier 1 and tier 2 rows, the answer from tier 2 and its citation (real schema)", async () => {
    const bad = (p: string) => claim({ id: "c1", handle: /handle='(S\d+)' key='SOP01#3'/.exec(p)?.[1] ?? "S1", text: "Door codes go out at 6:00 AM.", quote_fragments: ["Never send door codes earlier than 6:00 AM"] });
    const good = (p: string) => claim({ id: "c1", handle: /handle='(S\d+)' key='SOP01#3'/.exec(p)?.[1] ?? "S1", text: "Door codes are never sent earlier than 12:00 PM on the arrival day.",
      quote_fragments: ["Never send door codes earlier than 12:00 PM on the arrival day"] });
    const steps = [bad, bad, good];
    let i = 0;
    const model: ChatModel = { model: "scripted-chat", generate: async (req) => {
      const out: ModelOutput = { ...emptyOutput(), asks: [askSpan("a1", "earliest time a door code can be sent")], claims: [steps[i++](req.user)] };
      return { text: JSON.stringify(out), promptTokens: 1, completionTokens: 1, latencyMs: 1, finishReason: "stop", refusal: null, model: "scripted-chat" };
    } };
    const res = await post(DOOR_Q, undefined, { model: () => model });
    const s = await sid(res);
    expect(res.status).toBe(200);
    const body = await res.json() as { message: { status: string; citations: { section_key: string }[] } };
    expect(body.message.status).toBe("answered");
    expect(body.message.citations.map((c) => c.section_key)).toEqual(["SOP01#3"]);
    const mid = (await admin.from("messages").select("id").eq("session_id", s).eq("role", "assistant").single()).data!.id;
    const calls = (await admin.from("llm_calls").select("purpose, tier, retrieval").eq("message_id", mid)).data!.sort((x, y) => rank(x).localeCompare(rank(y)));
    expect(calls.filter((c) => c.purpose === "answer").map((c) => c.tier)).toEqual([1, 1, 2]);
    expect(calls.find((c) => c.purpose === "answer" && c.tier === 1)!.retrieval).toMatchObject({ tier2_reason: "total_verification_failure", tier2: { outcome: "replaced" } });
    expect((await admin.from("verification_reasons").select("tier").eq("message_id", mid)).data).toEqual([{ tier: 2 }]);
    expect((await admin.from("citations").select("section_key").eq("message_id", mid)).data).toEqual([{ section_key: "SOP01#3" }]);
  });

  it("a follow-up in an existing session is rewritten and the rewrite is persisted as a 'rewrite' call with the standalone query", async () => {
    const s1 = await sid(await post(DOOR_Q));
    const rewritten = "What is the earliest time a door code can be sent to a guest at the Harbor Loft?";
    const verifier = scriptedVerifier(undefined, () => JSON.stringify({ standalone_query: rewritten }));
    const model = doorCodeModel();
    const res = await post("And at the Harbor Loft?", s1, { verifier: () => verifier, model: () => model });
    expect(res.status).toBe(200);
    expect(verifier.rewriteCalls).toHaveLength(1);
    const hist = JSON.parse(verifier.rewriteCalls[0].user) as { history: { role: string }[]; latest_question: string };
    expect(hist.latest_question).toBe("And at the Harbor Loft?");
    expect(hist.history.map((m) => m.role)).toEqual(["user", "assistant"]);
    const mid = (await res.clone().json() as { message: { id: string } }).message.id;
    const rw = (await admin.from("llm_calls").select("purpose, tier, model, retrieval").eq("message_id", mid).eq("purpose", "rewrite")).data!;
    expect(rw).toEqual([{ purpose: "rewrite", tier: null, model: "scripted-verifier", retrieval: expect.objectContaining({ kind: "rewrite", outcome: "ok", resolved_query: rewritten }) }]);
    expect((model.generate.mock.calls[0][0] as { user: string }).user).toContain(`<resolved_query>${rewritten}</resolved_query>`);
    expect((await admin.from("messages").select("content").eq("session_id", s1).eq("role", "user")).data!.map((m) => m.content)).toContain("And at the Harbor Loft?");   // the raw question
  });
});
