import { describe, expect, it, vi } from "vitest";
import { NextResponse } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import { sanitizeRetrieval, toCallRow } from "@/lib/admin/call-log";
import { listCalls } from "@/lib/admin/queries";
import { handleListCalls, type AdminDeps } from "@/lib/admin/handler";
import { CALL_LOG_LIMIT } from "@/lib/shared/admin";

// Admin call log (SPEC A10 "Logging", M4 task 2). The retrieval shape below is the one the pipeline really stores
// (lib/rag/pipeline.ts retrievalMeta + drops/ask_fallback/status), inspected in the local database before this was written.
const REAL = {
  gate: { low_confidence: false, top_cosine: 0.62, max_lex_cov: 0.75, min_sim: 0.25, abstain_max_lex_cov: 0.5 },
  results: [
    { section_key: "SOP01#3", rrf: 0.0325, vec_rank: 1, fts_rank: 2, cosine: 0.62, lex_cov: 0.75, via_xref: false },
    { section_key: "SOP02#4.1", rrf: 0.0159, vec_rank: null, fts_rank: 5, cosine: 0.31, lex_cov: 0.4, via_xref: false },
  ],
  tier2_reason: null, drops: { "claim:d2": 1, "claim:d5": 2 }, ask_fallback: false, status: "answered",
};

describe("sanitizeRetrieval: allowlist only", () => {
  it("keeps the real stored shape", () => {
    const s = sanitizeRetrieval(REAL)!;
    expect(s.gate).toEqual({ low_confidence: false, top_cosine: 0.62, max_lex_cov: 0.75, min_sim: 0.25, abstain_max_lex_cov: 0.5 });
    expect(s.results).toHaveLength(2);
    expect(s.results[1]).toMatchObject({ section_key: "SOP02#4.1", vec_rank: null, fts_rank: 5 });
    expect(s.drops).toEqual({ "claim:d2": 1, "claim:d5": 2 });
    expect(s).toMatchObject({ status: "answered", ask_fallback: false, tier2_reason: null });
  });
  it("drops unexpected fields, so prompt or answer text can never pass through", () => {
    const evil = { ...REAL, prompt: "SECRET-PROMPT", answer: "SECRET-ANSWER", question: "SECRET-QUESTION", error: "SECRET-PROVIDER-ERROR",
      gate: { ...REAL.gate, note: "SECRET-NOTE" }, results: [{ ...REAL.results[0], text: "SECRET-TEXT" }] };
    expect(JSON.stringify(sanitizeRetrieval(evil))).not.toContain("SECRET");
  });
  it("rejects values that are not what they should be", () => {
    const s = sanitizeRetrieval({
      gate: { low_confidence: "yes", top_cosine: "0.5", max_lex_cov: NaN, min_sim: Infinity, abstain_max_lex_cov: null },
      results: [{ section_key: "What is the guest's door code? SECRET", rrf: 1 }, { section_key: "SOP01#3", rrf: "x", cosine: {}, via_xref: "true" }, "str", null],
      tier2_reason: "Because the guest said SECRET words", drops: { "claim:d2": "1", "free text SECRET": 3, "claim:ok": 2 }, ask_fallback: "no", status: "weird",
    })!;
    expect(s.gate).toEqual({ low_confidence: null, top_cosine: null, max_lex_cov: null, min_sim: null, abstain_max_lex_cov: null });
    expect(s.results).toEqual([{ section_key: "SOP01#3", rrf: null, vec_rank: null, fts_rank: null, cosine: null, lex_cov: null, via_xref: false }]);
    expect(s.tier2_reason).toBeNull();
    expect(s.drops).toEqual({ "claim:ok": 2 });
    expect(s.ask_fallback).toBeNull(); expect(s.status).toBeNull();
    expect(JSON.stringify(s)).not.toContain("SECRET");
  });
  it("bounds the number of results and drops, and returns null for non-objects", () => {
    const many = { results: Array.from({ length: 80 }, (_, i) => ({ section_key: `SOP01#${i}`, rrf: 0.1 })), drops: Object.fromEntries(Array.from({ length: 80 }, (_, i) => [`claim:d${i}`, 1])) };
    const s = sanitizeRetrieval(many)!;
    expect(s.results.length).toBe(50); expect(Object.keys(s.drops).length).toBe(40);
    for (const v of [null, undefined, "text", 5, [], [REAL]]) expect(sanitizeRetrieval(v)).toBeNull();
  });
});

describe("toCallRow", () => {
  const base = { id: "i1", user_id: "12345678-aaaa-4bbb-8ccc-1234567890ab", purpose: "answer", tier: 1, model: "m", prompt_tokens: 10, completion_tokens: 5, latency_ms: 120, retrieval: REAL, created_at: "2026-12-02T10:00:00Z" };
  it("shows a short user reference, never an email or the full id, and no message id", () => {
    const row = toCallRow({ ...base, message_id: "SECRET-MSG", email: "a@x.test" } as never)!;
    expect(row.user_ref).toBe("12345678");
    expect(JSON.stringify(row)).not.toMatch(/SECRET|@|aaaa-4bbb/);
    expect(toCallRow({ ...base, user_id: null })!.user_ref).toBeNull();
  });
  it("skips rows with an unknown purpose and tolerates null metrics and null retrieval (embedding rows)", () => {
    expect(toCallRow({ ...base, purpose: "something_else" })).toBeNull();
    expect(toCallRow({ ...base, purpose: "embedding", tier: null, prompt_tokens: null, completion_tokens: null, retrieval: null })).toMatchObject({ purpose: "embedding", tier: null, prompt_tokens: null, retrieval: null });
  });
});

// A recording query builder: remembers every method call so the exact query can be asserted.
function recorder(result: { data: unknown; error: unknown }) {
  const log: [string, unknown[]][] = [];
  const c: unknown = new Proxy(function () {}, {
    get(_t, prop: string) {
      if (prop === "then") return (res: (v: unknown) => unknown) => Promise.resolve(result).then(res);
      return (...args: unknown[]) => { log.push([prop, args]); return c; };
    },
  });
  const from = vi.fn((t: string) => { log.push(["from", [t]]); return c; });
  return { log, from, client: { from } as unknown as SupabaseClient };
}

describe("listCalls", () => {
  it("reads llm_calls newest first with a limit of exactly 100 and an explicit column list", async () => {
    const rec = recorder({ data: [], error: null });
    await listCalls(rec.client);
    expect(CALL_LOG_LIMIT).toBe(100);
    expect(rec.log.find(([m]) => m === "from")![1]).toEqual(["llm_calls"]);
    expect(rec.log.find(([m]) => m === "limit")![1]).toEqual([100]);
    expect(rec.log.find(([m]) => m === "order")![1]).toEqual(["created_at", { ascending: false }]);
    const cols = String(rec.log.find(([m]) => m === "select")![1][0]);
    expect(cols).not.toMatch(/message_id|\*/);
    expect(cols.split(",").map((s) => s.trim())).toEqual(["id", "user_id", "purpose", "tier", "model", "prompt_tokens", "completion_tokens", "latency_ms", "retrieval", "created_at"]);
    expect(rec.log.some(([m]) => m === "insert" || m === "update" || m === "delete" || m === "rpc")).toBe(false);
  });
  it("throws a generic error (no database detail) when the query fails", async () => {
    await expect(listCalls(recorder({ data: null, error: { message: "SECRET-DB-DETAIL" } }).client)).rejects.toThrow("reading call log failed");
  });
  it("returns sanitized rows only", async () => {
    const data = [{ id: "1", user_id: null, purpose: "answer", tier: 1, model: "m", prompt_tokens: 1, completion_tokens: 1, latency_ms: 1, created_at: "2026-12-02T10:00:00Z",
      retrieval: { ...REAL, prompt: "SECRET-PROMPT" } }];
    const rows = await listCalls(recorder({ data, error: null }).client);
    expect(JSON.stringify(rows)).not.toContain("SECRET");
  });
});

describe("handleListCalls", () => {
  const mk = (over: Partial<AdminDeps> = {}) => {
    const admin = vi.fn(() => { throw new Error("the secret-key client must not be used for the call log"); });
    const deps: AdminDeps = { authenticate: async () => ({ user: { id: "a" }, supabase: recorder({ data: [], error: null }).client }), admin, embedder: () => { throw new Error("no"); },
      env: () => "development", commitLimit: 1, log: () => undefined, ...over };
    return { deps, admin };
  };
  it("401/403 from authentication are returned unchanged, with no database access and no admin client", async () => {
    for (const status of [401, 403]) {
      const from = vi.fn();
      const { deps, admin } = mk({ authenticate: async () => ({ error: NextResponse.json({ error: status === 401 ? "unauthorized" : "forbidden" }, { status }) }) });
      const res = await handleListCalls({ ...deps });
      expect(res.status).toBe(status);
      expect(admin).not.toHaveBeenCalled(); expect(from).not.toHaveBeenCalled();
    }
  });
  it("returns an empty list (the empty state) as 200 JSON with no-store, using the user-scoped client only", async () => {
    const { deps, admin } = mk();
    const res = await handleListCalls(deps);
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    expect(await res.json()).toEqual({ calls: [] });
    expect(admin).not.toHaveBeenCalled();
  });
  it("500 with a generic message and no database detail when the read fails", async () => {
    const { deps } = mk({ authenticate: async () => ({ user: { id: "a" }, supabase: recorder({ data: null, error: { message: "SECRET-DB-DETAIL" } }).client }) });
    const res = await handleListCalls(deps);
    expect(res.status).toBe(500);
    expect(JSON.stringify(await res.json())).not.toContain("SECRET");
  });
});
