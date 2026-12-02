import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { clients } from "../rls/helpers";
import { listCalls } from "@/lib/admin/queries";

// Call log against a real database (LOCAL STACK ONLY). The admin and the normal user read through user-scoped clients, so the
// RLS policy llm_calls_select (own rows or is_admin()) is what is being tested. Rows are tagged with a marker model name and
// removed afterwards; user A is promoted for the duration of the file and restored.
const MARK = "m4-calllog-test";
let admin: SupabaseClient, a: SupabaseClient, b: SupabaseClient, aId: string, bId: string;
const row = (userId: string, i: number, over: Record<string, unknown> = {}) => ({ user_id: userId, purpose: "answer", tier: 1, model: MARK, prompt_tokens: i, completion_tokens: 1,
  latency_ms: 10, retrieval: { gate: { low_confidence: false, top_cosine: 0.5, max_lex_cov: 0.7, min_sim: 0.25, abstain_max_lex_cov: 0.5 },
    results: [{ section_key: "SOP01#3", rrf: 0.03, vec_rank: 1, fts_rank: 1, cosine: 0.5, lex_cov: 0.7, via_xref: false }], tier2_reason: null, drops: {}, ask_fallback: false, status: "answered", ...over },
  created_at: new Date(Date.UTC(2099, 0, 1, 0, 0, i)).toISOString() });
const clean = () => admin.from("llm_calls").delete().eq("model", MARK);

beforeAll(async () => {
  ({ admin, a, b, aId, bId } = await clients());
  await clean();
  expect((await admin.from("profiles").update({ role: "admin" }).eq("id", aId)).error).toBeNull();
});
afterAll(async () => { await clean(); await admin.from("profiles").update({ role: "user" }).in("id", [aId, bId]); });

describe("call log (RLS, isolation, limit 100, empty state)", () => {
  it("empty state: with no rows of their own a normal user gets an empty list", async () => {
    await clean();
    const mine = (await listCalls(b)).filter((c) => c.model === MARK);
    expect(mine).toEqual([]);
  });

  it("returns exactly the newest 100 rows for an admin, in descending time order", async () => {
    const rows = Array.from({ length: 105 }, (_, i) => row(i % 2 ? aId : bId, i + 1));
    expect((await admin.from("llm_calls").insert(rows)).error).toBeNull();
    const got = await listCalls(a);
    expect(got).toHaveLength(100);
    const times = got.map((c) => Date.parse(c.created_at));
    expect([...times].sort((x, y) => y - x)).toEqual(times);
    expect(got.every((c) => c.model === MARK)).toBe(true);          // the test rows are dated 2099, so they are the newest in the table
    expect(got[0].prompt_tokens).toBe(105);                          // newest first
    expect(got[99].prompt_tokens).toBe(6);                           // the 5 oldest of the 105 are cut off by the limit
  });

  it("isolation: a normal user sees only their own calls; the admin sees everyone's", async () => {
    await clean();
    expect((await admin.from("llm_calls").insert([row(aId, 1), row(aId, 2), row(bId, 3)])).error).toBeNull();
    const asB = (await listCalls(b)).filter((c) => c.model === MARK);
    expect(asB).toHaveLength(1);
    expect(asB[0].user_ref).toBe(bId.slice(0, 8));
    const asA = (await listCalls(a)).filter((c) => c.model === MARK);
    expect(asA.map((c) => c.user_ref).sort()).toEqual([aId.slice(0, 8), aId.slice(0, 8), bId.slice(0, 8)].sort());
  });

  it("stored free text in the retrieval column cannot reach the admin response", async () => {
    await clean();
    const leaky = row(bId, 1, { question: "SECRET-QUESTION", prompt: "SECRET-PROMPT", results: [{ section_key: "What is the SECRET door code?", rrf: 1 }] });
    expect((await admin.from("llm_calls").insert([leaky])).error).toBeNull();
    const got = (await listCalls(a)).filter((c) => c.model === MARK);
    expect(got).toHaveLength(1);
    expect(JSON.stringify(got)).not.toContain("SECRET");
  });

  it("the call log is read-only for users: no insert or delete through the user-scoped client", async () => {
    await clean();
    expect((await a.from("llm_calls").insert(row(aId, 1))).error).not.toBeNull();
    await admin.from("llm_calls").insert([row(aId, 1)]);
    await a.from("llm_calls").delete().eq("model", MARK);
    expect(((await admin.from("llm_calls").select("id", { count: "exact", head: true }).eq("model", MARK)).count)).toBe(1);
  });
});
