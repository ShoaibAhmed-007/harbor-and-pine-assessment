import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import type { SupabaseClient } from "@supabase/supabase-js";
import { clients } from "../rls/helpers";
import { parseSopMarkdown } from "@/lib/ingest/parse";
import { applyIngestion } from "@/lib/ingest/apply";
import { fakeEmbedder } from "@/lib/ingest/embed";
import { handleChat, type ChatDeps } from "@/lib/chat/handler";
import { PersistenceError, SessionNotFound, finishTurn, startTurn } from "@/lib/chat/persist";
import { deleteSession, getSession, listSessions, renameSession } from "@/lib/chat/sessions";
import { clearNameMaskCache } from "@/lib/rag/masks";
import { GENERIC_ERROR, ABSTENTION_OPENING } from "@/lib/rag/strings";
import { DOOR_Q, doorCodeModel, throwingModel } from "../unit/chat-fixtures";
import { scriptedVerifier } from "../unit/verifier-fixtures";
import { ensureWindowRoom } from "./rate-window";

// The real handler against the LOCAL stack: real PostgREST, real RLS, real start_turn / finish_turn / rate_limit_hit.
// Embeddings are fakes and the model is scripted, so this verifies plumbing, persistence and isolation, not answer quality.
// Real OpenAI and Supabase verification is BLOCKED until credentials exist.
const LOCAL = Boolean(process.env.TEST_JWT_SECRET);
const ROOT = path.resolve(__dirname, "../..");

describe.skipIf(!LOCAL)("POST /api/chat and sessions against the local stack", () => {
  let admin: SupabaseClient, a: SupabaseClient, b: SupabaseClient, aId: string, bId: string;
  const created: string[] = [];

  const depsFor = (who: "a" | "b", over: Partial<ChatDeps> = {}): ChatDeps => ({
    authenticate: async () => ({ user: { id: who === "a" ? aId : bId }, supabase: who === "a" ? a : b }),
    admin: () => admin, embedder: () => fakeEmbedder(), model: () => doorCodeModel(), verifier: () => scriptedVerifier(),
    rateLimit: { perMinute: 1000, perHour: 1000, globalPerHour: 1000 }, log: () => {}, ...over,
  });
  const ask = (deps: ChatDeps, question: string, sessionId?: string) =>
    handleChat(new Request("http://localhost/api/chat", { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify(sessionId ? { question, session_id: sessionId } : { question }) }), deps);
  const count = async (table: string, col: string, val: string) =>
    (await admin.from(table).select("id", { count: "exact", head: true }).eq(col, val)).count ?? 0;

  beforeAll(async () => {
    ({ admin, a, b, aId, bId } = await clients());
    const dir = path.join(ROOT, "sops");
    const docs = readdirSync(dir).filter((f) => f.endsWith(".md")).sort().map((f) => parseSopMarkdown(readFileSync(path.join(dir, f), "utf8"), f));
    const r = await applyIngestion(admin, docs, { env: "development", embedder: fakeEmbedder(), source: "folder" });
    expect(r.errors).toEqual([]);
  });
  beforeEach(async () => { clearNameMaskCache(); await admin.from("rate_limits").delete().like("key", "chat:%"); });
  // Runs even when a test fails or times out (a final "cleanup test" would not be guaranteed to matter after a hook failure).
  afterAll(async () => {
    for (const id of created) await admin.from("chat_sessions").delete().eq("id", id);
    await admin.from("rate_limits").delete().like("key", "chat:%");
  });

  it("answers end to end and persists the user turn, assistant turn, citations and llm_calls", async () => {
    const res = await ask(depsFor("a"), DOOR_Q);
    expect(res.status).toBe(200);
    const out = await res.json() as { session_id: string; user_message_id: string; message: { id: string; status: string; content: string; citations: { section_key: string }[] } };
    created.push(out.session_id);
    expect(out.message.status).toBe("answered");
    expect(out.message.citations.map((c) => c.section_key)).toEqual(["SOP01#3"]);

    const msgs = await a.from("messages").select("id, role, status, content, answer").eq("session_id", out.session_id).order("created_at");
    expect(msgs.data!.map((m) => [m.role, m.status])).toEqual([["user", null], ["assistant", "answered"]]);
    expect(msgs.data![0].content).toBe(DOOR_Q);
    expect(msgs.data![1].id).toBe(out.message.id);
    expect((msgs.data![1].answer as { status: string }).status).toBe("answered");

    const cites = await a.from("citations").select("section_id, section_key, kind, quote_fragments").eq("message_id", out.message.id);
    expect(cites.data).toHaveLength(1);
    const sec = await admin.from("sop_sections").select("id").eq("section_key", "SOP01#3").eq("is_active", true).single();
    expect(cites.data![0]).toMatchObject({ section_id: sec.data!.id, kind: "claim" });

    const calls = await a.from("llm_calls").select("purpose, tier, model, prompt_tokens, retrieval").eq("message_id", out.message.id).order("purpose");
    expect(calls.data!.map((c) => c.purpose).sort()).toEqual(["answer", "embedding", "entailment"]);
    expect(calls.data!.find((c) => c.purpose === "answer")).toMatchObject({ tier: 1, prompt_tokens: 120 });

    const s = await a.from("chat_sessions").select("title, user_id").eq("id", out.session_id).single();
    expect(s.data).toMatchObject({ title: DOOR_Q, user_id: aId });
  });

  it("isolates users: B cannot read A's conversation and cannot post into it", async () => {
    const first = await (await ask(depsFor("a"), DOOR_Q)).json() as { session_id: string; message: { id: string } };
    created.push(first.session_id);
    for (const [table, col, val] of [["chat_sessions", "id", first.session_id], ["messages", "session_id", first.session_id],
      ["citations", "message_id", first.message.id], ["llm_calls", "message_id", first.message.id]] as const) {
      const r = await b.from(table).select("id").eq(col, val);
      expect(r.data, table).toEqual([]);
    }
    const before = await count("messages", "session_id", first.session_id);
    const res = await ask(depsFor("b"), DOOR_Q, first.session_id);
    expect(res.status).toBe(404);
    expect(await count("messages", "session_id", first.session_id)).toBe(before);       // nothing written into A's session
    expect((await getSession(b, first.session_id))).toBeNull();
  });

  it("start_turn and finish_turn enforce ownership themselves (they run as service_role and bypass RLS)", async () => {
    const t = await startTurn(admin, { userId: aId, sessionId: null, question: "ownership probe" });
    created.push(t.sessionId);
    await expect(startTurn(admin, { userId: bId, sessionId: t.sessionId, question: "intrusion" })).rejects.toBeInstanceOf(SessionNotFound);
    const base = { session_id: t.sessionId, user_message_id: t.userMessageId, status: "answered" as const, content: "x", answer: null, citations: [], llm_calls: [] };
    await expect(finishTurn(admin, { ...base, user_id: bId })).rejects.toBeInstanceOf(SessionNotFound);
    await expect(finishTurn(admin, { ...base, user_id: aId, user_message_id: "00000000-0000-4000-8000-000000000000" })).rejects.toBeInstanceOf(SessionNotFound);
    expect(await count("messages", "session_id", t.sessionId)).toBe(1);                   // only A's user message exists
  });

  it("persists the assistant message, citations and llm_calls atomically: a bad citation rolls everything back", async () => {
    const t = await startTurn(admin, { userId: aId, sessionId: null, question: "atomicity probe" });
    created.push(t.sessionId);
    const sec = await admin.from("sop_sections").select("id").eq("section_key", "SOP01#3").eq("is_active", true).single();
    const good = { section_id: sec.data!.id, section_key: "SOP01#3", kind: "claim" as const, quote_fragments: ["abc def ghi jkl"], verification: {}, ordinal: 1 };
    const bad = { ...good, section_id: "00000000-0000-4000-8000-000000000000", ordinal: 2 };       // violates the foreign key
    const llm = [{ purpose: "answer" as const, tier: 1, model: "m", prompt_tokens: 1, completion_tokens: 1, latency_ms: 1, retrieval: null }];
    await expect(finishTurn(admin, { user_id: aId, session_id: t.sessionId, user_message_id: t.userMessageId, status: "answered",
      content: "x", answer: {}, citations: [good, bad], llm_calls: llm })).rejects.toBeInstanceOf(PersistenceError);
    const assistants = await admin.from("messages").select("id").eq("session_id", t.sessionId).eq("role", "assistant");
    expect(assistants.data).toEqual([]);                                                  // no assistant message
    expect((await admin.from("citations").select("id").eq("user_id", aId).eq("quote_fragments", "{\"abc def ghi jkl\"}")).data).toEqual([]);   // the good citation rolled back too
    // and the same payload without the bad row commits all three records together
    const id = await finishTurn(admin, { user_id: aId, session_id: t.sessionId, user_message_id: t.userMessageId, status: "answered",
      content: "x", answer: {}, citations: [good], llm_calls: llm });
    expect(await count("citations", "message_id", id)).toBe(1);
    expect(await count("llm_calls", "message_id", id)).toBe(1);
  });

  it("the browser cannot create assistant messages, citations or call the trusted functions", async () => {
    const t = await startTurn(admin, { userId: aId, sessionId: null, question: "forgery probe" });
    created.push(t.sessionId);
    const forgedMsg = await a.from("messages").insert({ session_id: t.sessionId, user_id: aId, role: "assistant", content: "forged", status: "answered" });
    expect(forgedMsg.error).toBeTruthy();
    const sec = await admin.from("sop_sections").select("id").eq("section_key", "SOP01#3").eq("is_active", true).single();
    expect((await a.from("citations").insert({ message_id: t.userMessageId, user_id: aId, section_id: sec.data!.id, section_key: "SOP01#3", kind: "claim", quote_fragments: ["x"], ordinal: 1 })).error).toBeTruthy();
    for (const fn of ["start_turn", "finish_turn", "rate_limit_hit"]) expect((await a.rpc(fn, {})).error, fn).toBeTruthy();
    expect(await count("messages", "session_id", t.sessionId)).toBe(1);
    // the API contract also refuses forged fields (strict schema)
    const res = await handleChat(new Request("http://localhost/api/chat", { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ question: "hi", role: "assistant", content: "forged" }) }), depsFor("a"));
    expect(res.status).toBe(400);
  });

  it("low-confidence abstention persists not_covered with the fixed opening, no model call, no citations", async () => {
    const model = doorCodeModel();
    const res = await ask(depsFor("a", { model: () => model }), "zzqx plorf wibble quux");
    expect(res.status).toBe(200);
    const out = await res.json() as { session_id: string; message: { id: string; status: string; content: string; citations: unknown[] } };
    created.push(out.session_id);
    expect(out.message).toMatchObject({ status: "not_covered", content: ABSTENTION_OPENING, citations: [] });
    expect(model.generate).not.toHaveBeenCalled();
    expect(await count("citations", "message_id", out.message.id)).toBe(0);
    const calls = await admin.from("llm_calls").select("purpose, retrieval").eq("message_id", out.message.id);
    expect(calls.data!.map((c) => c.purpose)).toEqual(["embedding"]);
    expect((calls.data![0].retrieval as { gate: { low_confidence: boolean } }).gate.low_confidence).toBe(true);
  });

  it("a provider failure is persisted as an error turn (never not_covered), and the user can retry in the same session", async () => {
    const res = await ask(depsFor("a", { model: () => throwingModel() }), DOOR_Q);
    expect(res.status).toBe(502);
    const out = await res.json() as { session_id: string; assistant_message_id: string };
    created.push(out.session_id);
    const err = await a.from("messages").select("status, content, answer").eq("id", out.assistant_message_id).single();
    expect(err.data).toEqual({ status: "error", content: GENERIC_ERROR, answer: null });
    expect(await count("citations", "message_id", out.assistant_message_id)).toBe(0);
    const retry = await ask(depsFor("a"), DOOR_Q, out.session_id);                        // last message is the assistant error, so a retry is allowed
    expect(retry.status).toBe(200);
    expect(await count("messages", "session_id", out.session_id)).toBe(4);
  });

  it("duplicate-turn protection: a pending turn blocks a new one until it completes or expires", async () => {
    const t = await startTurn(admin, { userId: aId, sessionId: null, question: "pending probe" });
    created.push(t.sessionId);
    const blocked = await ask(depsFor("a"), DOOR_Q, t.sessionId);
    expect(blocked.status).toBe(409);
    expect(await count("messages", "session_id", t.sessionId)).toBe(1);
    await admin.from("messages").update({ created_at: new Date(Date.now() - 300_000).toISOString() }).eq("id", t.userMessageId);
    expect((await ask(depsFor("a"), DOOR_Q, t.sessionId)).status).toBe(200);               // an orphaned turn expires
  });

  it("rate limits through the real rate_limit_hit: 429 with Retry-After, per user, and no persistence when denied", async () => {
    await ensureWindowRoom(admin, 60);                       // all hits below must fall inside one database-clock window
    const deps = depsFor("a", { rateLimit: { perMinute: 2, perHour: 1000, globalPerHour: 1000 } });
    for (let i = 0; i < 2; i++) { const r = await ask(deps, DOOR_Q); created.push(((await r.json()) as { session_id: string }).session_id); expect(r.status).toBe(200); }
    const before = (await admin.from("messages").select("id", { count: "exact", head: true }).eq("user_id", aId)).count;
    const denied = await ask(deps, DOOR_Q);
    expect(denied.status).toBe(429);
    const ra = Number(denied.headers.get("Retry-After"));
    expect(ra).toBeGreaterThanOrEqual(1);
    expect(ra).toBeLessThanOrEqual(60);
    expect((await denied.json() as { message: string }).message).toBe(`Too many requests. Try again in ${ra} seconds.`);
    expect((await admin.from("messages").select("id", { count: "exact", head: true }).eq("user_id", aId)).count).toBe(before);
    // B has an independent per-user bucket
    expect((await ask(depsFor("b", { rateLimit: { perMinute: 2, perHour: 1000, globalPerHour: 1000 } }), DOOR_Q)).status).toBe(200);
  });

  it("window semantics, deterministically: a full counter in an EARLIER window never leaks into the current one", async () => {
    const key = `chat:m:boundary-${Date.now()}`;
    try {
      await admin.from("rate_limits").insert({ key, window_start: new Date(Date.now() - 600_000).toISOString(), count: 999 });   // an old window at 999 hits
      const first = await admin.rpc("rate_limit_hit", { p_key: key, p_limit: 1, p_window_seconds: 60 });
      expect(first.data[0].allowed).toBe(true);                                       // the new window starts at 1, not 1000
      const second = await admin.rpc("rate_limit_hit", { p_key: key, p_limit: 1, p_window_seconds: 60 });
      expect(second.data[0]).toMatchObject({ allowed: false });                       // and it still limits within its own window
      expect(second.data[0].retry_after).toBeGreaterThanOrEqual(1);
      expect(second.data[0].retry_after).toBeLessThanOrEqual(60);
    } finally { await admin.from("rate_limits").delete().eq("key", key); }
  });

  it("enforces the global cost backstop across users", async () => {
    await ensureWindowRoom(admin, 3600);
    const deps = (who: "a" | "b") => depsFor(who, { rateLimit: { perMinute: 1000, perHour: 1000, globalPerHour: 1 } });
    expect((await ask(deps("a"), DOOR_Q)).status).toBe(200);
    expect((await ask(deps("b"), DOOR_Q)).status).toBe(429);
  });

  it("session operations use the user's own rows: list, get, rename (title only), delete with cascade", async () => {
    const out = await (await ask(depsFor("a"), DOOR_Q)).json() as { session_id: string; message: { id: string } };
    const sid = out.session_id;
    expect((await listSessions(a)).some((s) => s.id === sid)).toBe(true);
    expect((await listSessions(b)).some((s) => s.id === sid)).toBe(false);
    const detail = await getSession(a, sid);
    expect(detail!.messages).toHaveLength(2);
    expect((detail!.messages[1] as { citations: unknown[] }).citations).toHaveLength(1);

    expect(await renameSession(b, sid, "hijacked")).toBeNull();
    const renamed = await renameSession(a, sid, "Door codes");
    expect(renamed).toMatchObject({ id: sid, title: "Door codes" });
    expect((await admin.from("chat_sessions").select("user_id, created_at").eq("id", sid).single()).data!.user_id).toBe(aId);
    const sneaky = await a.from("chat_sessions").update({ user_id: bId }).eq("id", sid);       // the grant allows the title column only
    expect(sneaky.error).toBeTruthy();

    expect(await deleteSession(b, sid)).toBe(false);
    expect(await count("messages", "session_id", sid)).toBe(2);
    expect(await deleteSession(a, sid)).toBe(true);
    expect(await count("messages", "session_id", sid)).toBe(0);                               // cascade
    expect(await count("citations", "message_id", out.message.id)).toBe(0);
    expect(await getSession(a, sid)).toBeNull();
    expect(await deleteSession(a, sid)).toBe(false);
  });

});
