import { beforeAll, afterAll, describe, expect, it } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { clients, vec } from "../rls/helpers";

// A12 "RLS and grants tests" and 1.1-C3, FIXTURE-DEPENDENT half. LOCAL STACK ONLY: it seeds the reserved fixture document SOP97 (two versions,
// a chat turn and a citation), and those rows can never be fully removed, so the local-only setup file refuses to start it against any remote
// project. Every original assertion is preserved. The fixture-independent half runs everywhere: tests/rls/remote-safe.test.ts.

let admin: SupabaseClient, a: SupabaseClient, b: SupabaseClient, anon: SupabaseClient;
let aId: string, bId: string;
let sessionA: string, userMsgA: string, assistantMsgA: string;
let citedOld: string, uncitedOld: string;

const section = (key: string, text: string, x: number) => ({
  section_key: key, part: 1, parent_key: null, depth: 2, ordinal: 1, numbering: key.split("#")[1],
  heading: key, heading_path: ["SOP 97: RLS fixture", key], content_md: text, content_hash: `c-${text}`,
  embed_hash: `e-${text}`, embed_text: `SOP 97: RLS fixture > ${key}\n${text}`, template_ids: [], xrefs: [],
  token_count: 5, embedding: vec(x),
});
const doc = (hash: string, sections: object[]) => ({
  doc_key: "SOP97", number: 97, title: "SOP 97: RLS fixture (evaluation only)", owner: "Evaluation harness",
  applies_to: "Tests", last_reviewed: "2026-12-01", metadata: {}, source_filename: "97-rls-fixture.md",
  content_hash: hash, raw_markdown: `# SOP 97 ${hash}`, sections,
});

async function rpcOk<T>(c: SupabaseClient, fn: string, args: object): Promise<T> {
  const { data, error } = await c.rpc(fn, args);
  if (error) throw new Error(`${fn}: ${error.message}`);
  return data as T;
}
async function turn(sessionId: string | null, citeSection: string) {
  const [t] = await rpcOk<{ session_id: string; message_id: string }[]>(admin, "start_turn",
    { p_user_id: aId, p_session_id: sessionId, p_question: "What is the fixture fee?" });
  const msg = await rpcOk<string>(admin, "finish_turn", { payload: {
    user_id: aId, session_id: t.session_id, user_message_id: t.message_id, status: "answered",
    content: "fixture answer", answer: { status: "answered" },
    citations: [{ section_id: citeSection, section_key: "SOP97#1", kind: "claim", quote_fragments: ["fixture"],
                  verification: {}, ordinal: 1 }],
    llm_calls: [{ purpose: "answer", tier: 1, model: "test", prompt_tokens: 1, completion_tokens: 1, latency_ms: 1 }],
  } });
  return { session: t.session_id, userMsg: t.message_id, assistantMsg: msg };
}
const denied = (r: { error: unknown }) => expect(r.error, "expected a permission error").toBeTruthy();

beforeAll(async () => {
  ({ admin, a, b, anon, aId, bId } = await clients());
  await rpcOk(admin, "apply_ingestion", { payload: { source: "folder", deletes: ["SOP97"] } });
  await rpcOk(admin, "apply_ingestion", { payload: { source: "folder", documents: [
    doc(`v1-${Date.now()}`, [section("SOP97#1", "fixture fee one", 0.5), section("SOP97#2", "fixture other", 0.4)]),
  ] } });
  const { data: v1 } = await admin.from("sop_sections").select("id, section_key").eq("is_active", true)
    .like("section_key", "SOP97#%");
  citedOld = v1!.find((s) => s.section_key === "SOP97#1")!.id;
  uncitedOld = v1!.find((s) => s.section_key === "SOP97#2")!.id;
  ({ session: sessionA, userMsg: userMsgA, assistantMsg: assistantMsgA } = await turn(null, citedOld));
  await rpcOk(admin, "apply_ingestion", { payload: { source: "folder", documents: [
    doc(`v2-${Date.now()}`, [section("SOP97#1", "fixture fee two", 0.5), section("SOP97#2", "fixture other", 0.4)]),
  ] } });
});

afterAll(async () => {
  if (!admin) return;
  await admin.from("chat_sessions").delete().eq("user_id", aId).like("title", "What is the fixture fee%");
  await admin.rpc("apply_ingestion", { payload: { source: "delete", deletes: ["SOP97"] } });
});

describe("isolation between users", () => {
  it("B cannot read A's session, messages, citations or llm_calls by id", async () => {
    expect((await b.from("chat_sessions").select("id").eq("id", sessionA)).data).toEqual([]);
    expect((await b.from("messages").select("id").eq("session_id", sessionA)).data).toEqual([]);
    expect((await b.from("citations").select("id").eq("message_id", assistantMsgA)).data).toEqual([]);
    expect((await b.from("llm_calls").select("id").eq("message_id", assistantMsgA)).data).toEqual([]);
  });
  it("A reads their own rows", async () => {
    expect((await a.from("messages").select("id").eq("session_id", sessionA)).data).toHaveLength(2);
    expect((await a.from("citations").select("id").eq("message_id", assistantMsgA)).data).toHaveLength(1);
  });
});

describe("no user writes except session title and delete", () => {
  it("denies every insert, including forged assistant messages and citations", async () => {
    denied(await a.from("messages").insert({ session_id: sessionA, user_id: aId, role: "assistant",
      content: "forged", status: "answered", answer: {} }));
    denied(await a.from("citations").insert({ message_id: assistantMsgA, user_id: aId, section_id: uncitedOld,
      section_key: "SOP97#2", kind: "claim", quote_fragments: ["x"], ordinal: 9 }));
    denied(await a.from("llm_calls").insert({ user_id: aId, purpose: "answer", model: "x" }));
    denied(await a.from("chat_sessions").insert({ user_id: aId, title: "x" }));
    denied(await a.from("sop_documents").insert({ doc_key: "SOP96", title: "x", version: 1, content_hash: "x",
      raw_markdown: "x", status: "active" }));
    denied(await a.from("sop_sections").update({ content_md: "x" }).eq("id", citedOld));
    const secBefore = (await admin.from("sop_sections").select("id", { count: "exact", head: true })).count;
    const docId = (await admin.from("sop_documents").select("id").eq("doc_key", "SOP97").eq("status", "active").single()).data!.id;
    denied(await a.from("sop_sections").insert({ document_id: docId, section_key: "SOP97#99", part: 1, depth: 2, ordinal: 99, heading: "forged", heading_path: ["forged"],
      content_md: "forged section", content_hash: "x", embed_hash: "x", embed_text: "forged section", token_count: 1, is_active: true }));
    denied(await b.from("sop_sections").insert({ document_id: docId, section_key: "SOP97#98", part: 1, depth: 2, ordinal: 98, heading: "forged", heading_path: ["forged"],
      content_md: "forged section", content_hash: "x", embed_hash: "x", embed_text: "forged section", token_count: 1, is_active: true }));
    expect((await admin.from("sop_sections").select("id", { count: "exact", head: true })).count).toBe(secBefore);     // no row was created
    expect((await admin.from("sop_sections").select("id").in("section_key", ["SOP97#99", "SOP97#98"])).data).toEqual([]);
    denied(await a.from("profiles").insert({ id: aId, role: "admin" }));
    denied(await a.from("rate_limits").insert({ key: "x", window_start: new Date().toISOString(), count: 0 }));
    const { count } = await admin.from("citations").select("id", { count: "exact", head: true })
      .eq("section_id", uncitedOld);
    expect(count).toBe(0);
  });
  it("denies updates to messages, citations and profile role", async () => {
    denied(await a.from("messages").update({ content: "edited" }).eq("id", userMsgA));
    denied(await a.from("citations").update({ section_id: uncitedOld }).eq("message_id", assistantMsgA));
    denied(await a.from("profiles").update({ role: "admin" }).eq("id", aId));
  });
  it("allows renaming only one's own session, and only the title", async () => {
    const own = await a.from("chat_sessions").update({ title: "What is the fixture fee? (renamed)" })
      .eq("id", sessionA).select("id");
    expect(own.error).toBeNull();
    expect(own.data).toHaveLength(1);
    const other = await b.from("chat_sessions").update({ title: "hijack" }).eq("id", sessionA).select("id");
    expect(other.data ?? []).toEqual([]);
    denied(await a.from("chat_sessions").update({ user_id: bId }).eq("id", sessionA));
  });
  it("deleting one's own session cascades; deleting another user's session affects nothing", async () => {
    const t = await turn(null, citedOld);
    expect((await b.from("chat_sessions").delete().eq("id", t.session).select("id")).data ?? []).toEqual([]);
    expect((await admin.from("messages").select("id").eq("session_id", t.session)).data).toHaveLength(2);
    expect((await a.from("chat_sessions").delete().eq("id", t.session)).error).toBeNull();
    expect((await admin.from("messages").select("id").eq("session_id", t.session)).data).toEqual([]);
    expect((await admin.from("citations").select("id").eq("message_id", t.assistantMsg)).data).toEqual([]);
  });
});

describe("RPC and anonymous access", () => {
  for (const [fn, args] of [
    ["apply_ingestion", { payload: { deletes: ["SOP01"] } }],
    ["start_turn", { p_user_id: "00000000-0000-0000-0000-000000000000", p_session_id: null, p_question: "x" }],
    ["finish_turn", { payload: {} }],
    ["rate_limit_hit", { p_key: "x", p_limit: 1, p_window_seconds: 60 }],
    ["audit_privileges", {}],
  ] as const) {
    it(`denies ${fn} to users and anonymous`, async () => {
      const [ra, ran] = [await a.rpc(fn, args), await anon.rpc(fn, args)];
      denied(ra);
      denied(ran);
      expect(ra.status, `${fn} as demo-a`).toBe(403);             // authenticated but not permitted
      expect(ran.status, `${fn} as anonymous`).toBe(401);         // anonymous
    });
  }
  it("gives anonymous nothing from any table", async () => {
    for (const t of ["profiles", "sop_documents", "sop_sections", "chat_sessions", "messages", "citations",
                     "llm_calls", "ingestion_runs", "rate_limits"]) {
      const r = await anon.from(t).select("*").limit(1);
      expect(r.error ?? (r.data?.length ? "rows returned" : null), `anon on ${t}`).toBeTruthy();
    }
  });
});

describe("historical citations and retrieval", () => {
  it("lets a user read a superseded section only through their own citation", async () => {
    expect((await a.from("sop_sections").select("id").eq("id", citedOld)).data).toHaveLength(1);
    expect((await a.from("sop_sections").select("id").eq("id", uncitedOld)).data).toEqual([]);
    expect((await b.from("sop_sections").select("id").eq("id", citedOld)).data).toEqual([]);
  });
  it("lets authenticated users call hybrid_search with an extensions.vector argument (1.1-C3)", async () => {
    const r = await a.rpc("hybrid_search", { query_text: "fixture fee", query_embedding: vec(0.5),
                                             doc_keys: ["SOP97"] });
    expect(r.error).toBeNull();
    expect((r.data as { section_key: string }[]).map((x) => x.section_key)).toContain("SOP97#1");
    const anonymous = await anon.rpc("hybrid_search", { query_text: "fixture fee", query_embedding: vec(0.5) });
    denied(anonymous);
    expect(anonymous.status).toBe(401);                            // 1.1-C3: anonymous receives exactly 401
    expect(r.status).toBe(200);
  });
  it("audit_privileges reports no violations", async () => {
    const r = await admin.rpc("audit_privileges");
    expect(r.error).toBeNull();
    expect(r.data).toEqual([]);
  });
});
