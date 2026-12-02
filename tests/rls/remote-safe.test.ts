import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { clients, vec } from "./helpers";
import { guardAdmin } from "./ledger";

// A12 RLS and grants tests: the FIXTURE-INDEPENDENT half. It runs on the local stack AND against hp-dev, so it must leave nothing behind.
// Side effects, reviewed line by line:
//   - It creates ONE chat session per test user (plus one throwaway session for the cascade test) through start_turn / finish_turn with NO
//     citations, titled "RLS-PROBE-<run id>". These are ordinary chat rows and are deleted in afterAll (cascade removes messages and llm_calls).
//   - It never creates SOP documents, sections, citations, ingestion runs or fixtures: its service-role client is wrapped by guardAdmin, which
//     throws on any such write. The insert/update attempts made as demo-a / demo-b are expected to be DENIED, and the tests assert no row appeared.
//   - rate_limit_hit probes use a "rls-probe-" key and are cleaned up.
// Properties that need a fixture (citations, superseded versions, hybrid_search returning rows, cascade of citations) live in tests/rls-local and
// are listed below as TODO so they can never be mistaken for passing here.
const RUN = randomUUID().slice(0, 8);
const TITLE = (who: string) => `RLS-PROBE-${RUN}-${who}`;

let admin: SupabaseClient, a: SupabaseClient, b: SupabaseClient, anon: SupabaseClient, aId: string, bId: string;
const sessions: string[] = [];
let sessionA = "", sessionB = "", userMsgA = "", assistantMsgA = "", assistantMsgB = "";

async function turn(userId: string, title: string) {
  const s = await admin.rpc("start_turn", { p_user_id: userId, p_session_id: null, p_question: title });
  if (s.error || !s.data?.[0]) throw new Error(`start_turn failed: ${s.error?.code ?? "no row"}`);
  const { session_id, message_id } = s.data[0] as { session_id: string; message_id: string };
  sessions.push(session_id);
  const f = await admin.rpc("finish_turn", { payload: { user_id: userId, session_id, user_message_id: message_id, status: "answered", content: "probe answer", answer: { status: "answered" },
    citations: [], llm_calls: [{ purpose: "answer", tier: 1, model: "rls-probe", prompt_tokens: 1, completion_tokens: 1, latency_ms: 1 }] } });
  if (f.error || typeof f.data !== "string") throw new Error(`finish_turn failed: ${f.error?.code ?? "no id"}`);
  return { session: session_id, userMsg: message_id, assistantMsg: f.data as string };
}
const denied = (r: { error: unknown }) => expect(r.error, "expected a permission error").toBeTruthy();
const count = async (table: string) => (await admin.from(table).select("id", { count: "exact", head: true })).count ?? -1;

beforeAll(async () => {
  const c = await clients();
  ({ a, b, anon, aId, bId } = c);
  admin = guardAdmin(c.admin);
  // Leftovers from an interrupted earlier run (sentinel titles only) are removed first.
  for (const uid of [aId, bId]) await admin.from("chat_sessions").delete().eq("user_id", uid).like("title", "RLS-PROBE-%");
  const A = await turn(aId, TITLE("a")), B = await turn(bId, TITLE("b"));
  ({ session: sessionA, userMsg: userMsgA, assistantMsg: assistantMsgA } = A);
  ({ session: sessionB, assistantMsg: assistantMsgB } = B);
});

afterAll(async () => {
  if (!admin) return;
  for (const id of sessions) await admin.from("chat_sessions").delete().eq("id", id);
  for (const uid of [aId, bId]) if (uid) await admin.from("chat_sessions").delete().eq("user_id", uid).like("title", "RLS-PROBE-%");
  await admin.from("rate_limits").delete().like("key", "rls-probe-%");
});

describe("isolation between users (A12)", () => {
  it("demo-b cannot read demo-a's session, messages or llm_calls by id, and demo-a cannot read demo-b's", async () => {
    expect((await b.from("chat_sessions").select("id").eq("id", sessionA)).data).toEqual([]);
    expect((await b.from("messages").select("id").eq("session_id", sessionA)).data).toEqual([]);
    expect((await b.from("llm_calls").select("id").eq("message_id", assistantMsgA)).data).toEqual([]);
    expect((await a.from("chat_sessions").select("id").eq("id", sessionB)).data).toEqual([]);
    expect((await a.from("messages").select("id").eq("session_id", sessionB)).data).toEqual([]);
    expect((await a.from("llm_calls").select("id").eq("message_id", assistantMsgB)).data).toEqual([]);
  });
  it("each user reads exactly their own rows, and a broad select returns nobody else's", async () => {
    expect((await a.from("chat_sessions").select("id").eq("id", sessionA)).data).toHaveLength(1);
    expect((await a.from("messages").select("id").eq("session_id", sessionA)).data).toHaveLength(2);
    expect((await a.from("llm_calls").select("id").eq("message_id", assistantMsgA)).data).toHaveLength(1);
    expect((await b.from("messages").select("id").eq("session_id", sessionB)).data).toHaveLength(2);
    const mineA = (await a.from("chat_sessions").select("id, user_id").like("title", `RLS-PROBE-${RUN}-%`)).data!;
    expect(mineA.map((s) => s.id)).toEqual([sessionA]);
    expect(mineA.every((s) => s.user_id === aId)).toBe(true);
    expect((await b.from("chat_sessions").select("id").like("title", `RLS-PROBE-${RUN}-%`)).data!.map((s) => s.id)).toEqual([sessionB]);
  });
  it("each user can read only their own profile row", async () => {
    const pa = await a.from("profiles").select("id, role");
    expect(pa.data).toEqual([{ id: aId, role: "user" }]);
    expect((await b.from("profiles").select("id, role")).data).toEqual([{ id: bId, role: "user" }]);
  });
});

describe("cross-user updates and deletes are denied and change nothing", () => {
  it("demo-a cannot rename or delete demo-b's session, and demo-b cannot touch demo-a's", async () => {
    for (const [actor, target, owner] of [[a, sessionB, "b"], [b, sessionA, "a"]] as const) {
      const upd = await actor.from("chat_sessions").update({ title: "hijacked" }).eq("id", target).select("id");
      expect(upd.data ?? [], `update as ${owner}'s intruder`).toEqual([]);
      const del = await actor.from("chat_sessions").delete().eq("id", target).select("id");
      expect(del.data ?? [], `delete as ${owner}'s intruder`).toEqual([]);
    }
    const intact = (await admin.from("chat_sessions").select("id, title").in("id", [sessionA, sessionB])).data!;
    expect(intact.map((s) => s.title).sort()).toEqual([TITLE("a"), TITLE("b")]);
    expect((await admin.from("messages").select("id").in("session_id", [sessionA, sessionB])).data).toHaveLength(4);
  });
  it("a user may rename their own session, and only the title column", async () => {
    const own = await a.from("chat_sessions").update({ title: `${TITLE("a")}-renamed` }).eq("id", sessionA).select("id, user_id");
    expect(own.error).toBeNull();
    expect(own.data).toEqual([{ id: sessionA, user_id: aId }]);
    denied(await a.from("chat_sessions").update({ user_id: bId }).eq("id", sessionA));
    denied(await a.from("chat_sessions").update({ created_at: new Date().toISOString() }).eq("id", sessionA));
    expect((await admin.from("chat_sessions").select("user_id").eq("id", sessionA).single()).data!.user_id).toBe(aId);
  });
  it("users cannot update messages, citations or their own role", async () => {
    denied(await a.from("messages").update({ content: "edited" }).eq("id", userMsgA));
    denied(await a.from("messages").update({ content: "edited" }).eq("id", assistantMsgA));
    denied(await a.from("citations").update({ section_key: "SOP00#0" }).eq("message_id", assistantMsgA));
    denied(await a.from("profiles").update({ role: "admin" }).eq("id", aId));
    denied(await b.from("profiles").update({ role: "admin" }).eq("id", bId));
    expect((await admin.from("messages").select("content").eq("id", userMsgA).single()).data!.content).toBe(TITLE("a"));
    expect((await admin.from("profiles").select("role").in("id", [aId, bId])).data!.map((p) => p.role)).toEqual(["user", "user"]);
  });
});

describe("users cannot forge or insert protected data", () => {
  it("denies inserts into every protected table, including a forged assistant message and a forged citation, and creates no rows", async () => {
    const before = { docs: await count("sop_documents"), secs: await count("sop_sections"), cites: await count("citations"), msgs: await count("messages"), calls: await count("llm_calls") };
    const ghost = randomUUID();                                        // never a real id: the grant check fires before any foreign key is evaluated
    for (const [who, c, uid, sess] of [["demo-a", a, aId, sessionA], ["demo-b", b, bId, sessionB]] as const) {
      denied(await c.from("messages").insert({ session_id: sess, user_id: uid, role: "assistant", content: "forged", status: "answered", answer: {} }));
      denied(await c.from("citations").insert({ message_id: ghost, user_id: uid, section_id: ghost, section_key: "SOP00#0", kind: "claim", quote_fragments: ["x"], ordinal: 1 }));
      denied(await c.from("llm_calls").insert({ user_id: uid, purpose: "answer", model: `forged-${who}` }));
      denied(await c.from("chat_sessions").insert({ user_id: uid, title: "forged" }));
      denied(await c.from("sop_documents").insert({ doc_key: "SOP00", title: "forged", version: 1, content_hash: "x", raw_markdown: "x", status: "active" }));
      denied(await c.from("sop_sections").insert({ document_id: ghost, section_key: "SOP00#99", part: 1, depth: 2, ordinal: 99, heading: "forged", heading_path: ["forged"],
        content_md: "forged", content_hash: "x", embed_hash: "x", embed_text: "forged", token_count: 1, is_active: true }));
      denied(await c.from("sop_sections").update({ content_md: "x" }).eq("id", ghost));
      denied(await c.from("sop_documents").update({ title: "x" }).eq("id", ghost));
      denied(await c.from("sop_sections").delete().eq("id", ghost));
      denied(await c.from("sop_documents").delete().eq("id", ghost));
      denied(await c.from("profiles").insert({ id: uid, role: "admin" }));
      denied(await c.from("rate_limits").insert({ key: "rls-probe-forged", window_start: new Date().toISOString(), count: 0 }));
      denied(await c.from("ingestion_runs").insert({ source: "folder", status: "applied" }));
    }
    const after = { docs: await count("sop_documents"), secs: await count("sop_sections"), cites: await count("citations"), msgs: await count("messages"), calls: await count("llm_calls") };
    expect(after).toEqual(before);                                       // no row of any kind was created by a user
    expect((await admin.from("sop_sections").select("id").in("section_key", ["SOP00#99"])).data).toEqual([]);
    expect((await admin.from("rate_limits").select("key").eq("key", "rls-probe-forged")).data).toEqual([]);
  });
});

describe("service-only functions (A12), exact HTTP status", () => {
  for (const [fn, args] of [
    ["apply_ingestion", { payload: { source: "folder", documents: [], deletes: [] } }],
    ["start_turn", { p_user_id: "00000000-0000-0000-0000-000000000000", p_session_id: null, p_question: "rls-probe" }],
    ["finish_turn", { payload: {} }],
    ["rate_limit_hit", { p_key: "rls-probe-denied", p_limit: 1, p_window_seconds: 60 }],
    ["audit_privileges", {}],
  ] as const) {
    it(`denies ${fn}: 403 for demo-a and demo-b, 401 for anonymous`, async () => {
      const [ra, rb, ran] = [await a.rpc(fn, args), await b.rpc(fn, args), await anon.rpc(fn, args)];
      for (const r of [ra, rb, ran]) denied(r);
      expect([ra.status, rb.status, ran.status]).toEqual([403, 403, 401]);
    });
  }
  it("the service-role client (seeding only) CAN call a service-only function: a negative control proving the denials are real", async () => {
    expect((await admin.rpc("audit_privileges")).error).toBeNull();
  });
  it("audit_privileges reports no violations on this database", async () => {
    const r = await admin.rpc("audit_privileges");
    expect(r.error).toBeNull();
    expect(r.data).toEqual([]);
  });
});

describe("anonymous access", () => {
  it("anonymous gets nothing from any table (401, never rows)", async () => {
    for (const t of ["profiles", "sop_documents", "sop_sections", "chat_sessions", "messages", "citations", "llm_calls", "ingestion_runs", "rate_limits"]) {
      const r = await anon.from(t).select("*").limit(1);
      expect(r.error, `anon on ${t}`).toBeTruthy();
      expect(r.status, `anon on ${t}`).toBe(401);
      expect(r.data ?? []).toEqual([]);
    }
  });
});

describe("hybrid_search (1.1-C3)", () => {
  it("authenticated users can call it with their own JWT and a JSON-array embedding; the call is permitted and RLS-bound; anonymous receives exactly 401", async () => {
    for (const [who, c] of [["demo-a", a], ["demo-b", b]] as const) {
      const r = await c.rpc("hybrid_search", { query_text: "rls probe", query_embedding: vec(0.5) });
      expect(r.error, who).toBeNull();
      expect(r.status, who).toBe(200);
      expect(Array.isArray(r.data), who).toBe(true);
    }
    const an = await anon.rpc("hybrid_search", { query_text: "rls probe", query_embedding: vec(0.5) });
    denied(an);
    expect(an.status).toBe(401);
  });
});

describe("deleting sessions", () => {
  it("deleting one's own session removes its messages and llm_calls; another user's delete affects nothing", async () => {
    const t = await turn(aId, TITLE("a-cascade"));
    expect((await b.from("chat_sessions").delete().eq("id", t.session).select("id")).data ?? []).toEqual([]);
    expect((await admin.from("messages").select("id").eq("session_id", t.session)).data).toHaveLength(2);
    expect((await a.from("chat_sessions").delete().eq("id", t.session)).error).toBeNull();
    expect((await admin.from("messages").select("id").eq("session_id", t.session)).data).toEqual([]);
    expect((await admin.from("llm_calls").select("id").eq("message_id", t.assistantMsg)).data).toEqual([]);
  });
});

// DEFERRED here, verified on the local stack by tests/rls-local (they need a fixture, and fixtures must never enter hp-dev). TODO is not PASS.
describe("DEFERRED to the local stack (need fixtures; never run against hp-dev)", () => {
  it.todo("demo-b cannot read demo-a's CITATIONS by id (needs a citation, which needs an SOP section)");
  it.todo("a forged citation pointing at a SUPERSEDED section is denied and creates no row (needs a superseded section)");
  it.todo("a user can read a superseded section only through a citation they own (needs two versions of a document)");
  it.todo("deleting one's own session also removes its CITATIONS (needs a citation)");
  it.todo("hybrid_search RETURNS ROWS for an authenticated user and respects active-only visibility (needs sections; real SOPs arrive at ingestion)");
  it.todo("inserting an sop_sections row that points at a REAL document id is denied (needs an existing document; the id-less variant above is verified)");
});
