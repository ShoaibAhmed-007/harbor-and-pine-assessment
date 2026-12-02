import { describe, expect, it, vi } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { FixtureWriteBlocked, guardAdmin } from "../rls/ledger";
import type { SupabaseClient } from "@supabase/supabase-js";

// The explicit split between tests that may touch hp-dev (tests/rls) and tests that create fixtures (tests/rls-local, tests/integration).
const dir = path.resolve(__dirname, "../rls");
const remoteSafeFiles = readdirSync(dir).filter((f) => f.endsWith(".test.ts"));
const src = (f: string) => readFileSync(path.join(dir, f), "utf8");

describe("static review of every file that may run against hp-dev (tests/rls)", () => {
  it("contains exactly the reviewed files", () => {
    expect(remoteSafeFiles.sort()).toEqual(["identity.test.ts", "remote-safe.test.ts"]);
  });
  it("never mentions a reserved fixture key, an ingestion helper or the SOP fixtures", () => {
    for (const f of remoteSafeFiles) {
      const code = src(f).replace(/\/\/.*$/gm, "");                                   // comments may explain what is NOT done
      for (const bad of [/SOP9\d/, /applyIngestion|softDelete|parseSopMarkdown|fakeEmbedder/, /eval\/fixtures/, /rawAdmin\.(from|rpc)\(/]) expect(bad.test(code), `${f}: ${bad}`).toBe(false);
    }
  });
  it("only ever writes through the service-role client when it is wrapped by guardAdmin", () => {
    const s = src("remote-safe.test.ts");
    expect(s).toContain("admin = guardAdmin(c.admin)");
    expect(/\bc\.admin\.(from|rpc)\(/.test(s)).toBe(false);                            // the unwrapped client is never used directly
    expect(/createClient\(/.test(s)).toBe(false);
  });
  it("never calls finish_turn with citations or apply_ingestion through any service-role path", () => {
    const code = src("remote-safe.test.ts").replace(/\/\/.*$/gm, "");
    expect(/citations:\s*\[\s*[^\]\s]/.test(code)).toBe(false);                       // finish_turn payloads carry citations: []
    expect(/admin\.rpc\(\s*["']apply_ingestion/.test(code)).toBe(false);
    expect(/admin\.from\(\s*["'](sop_documents|sop_sections|citations|ingestion_runs)["']\s*\)\s*\.(insert|update|upsert|delete)/.test(code)).toBe(false);
  });
  it("every deferred property is an explicit it.todo (reported as TODO, never as a pass) and is covered by the local suite", () => {
    const s = src("remote-safe.test.ts");
    const todos = [...s.matchAll(/it\.todo\(/g)].length;
    expect(todos).toBe(6);
    const local = readFileSync(path.resolve(__dirname, "../rls-local/rls.test.ts"), "utf8");
    for (const covered of ["superseded", "citations", "hybrid_search", "sop_sections"]) expect(local.includes(covered), covered).toBe(true);
  });
  it("the fixture-dependent half still contains the original assertions (nothing was weakened in the move)", () => {
    const local = readFileSync(path.resolve(__dirname, "../rls-local/rls.test.ts"), "utf8");
    for (const must of ["B cannot read A's session, messages, citations or llm_calls by id", "denies every insert, including forged assistant messages and citations",
      "denies updates to messages, citations and profile role", "allows renaming only one's own session, and only the title", "deleting one's own session cascades",
      "lets a user read a superseded section only through their own citation", "lets authenticated users call hybrid_search with an extensions.vector argument (1.1-C3)",
      "audit_privileges reports no violations", "gives anonymous nothing from any table"]) expect(local, must).toContain(must);
  });
});

describe("guardAdmin (the write ledger around the service-role client in remote-safe tests)", () => {
  const fake = () => {
    const calls: string[] = [];
    const builder = (table: string) => new Proxy({}, { get: (_t, p) => () => { calls.push(`${table}.${String(p)}`); return builder(table); } });
    const client = { from: (t: string) => builder(t), rpc: (fn: string, args?: unknown) => { calls.push(`rpc.${fn}`); return Promise.resolve({ data: args ?? null, error: null }); }, auth: { admin: {} } };
    return { calls, wrapped: guardAdmin(client as unknown as SupabaseClient) };
  };
  it("blocks every write to the SOP, citation and ingestion tables before anything is sent", () => {
    const { calls, wrapped } = fake();
    for (const table of ["sop_documents", "sop_sections", "citations", "ingestion_runs"]) for (const w of ["insert", "update", "upsert", "delete"]) {
      expect(() => (wrapped.from(table) as unknown as Record<string, () => unknown>)[w](), `${table}.${w}`).toThrow(FixtureWriteBlocked);
    }
    expect(calls).toEqual([]);
  });
  it("blocks apply_ingestion and finish_turn with citations, but allows finish_turn without them and start_turn", async () => {
    const { calls, wrapped } = fake();
    expect(() => wrapped.rpc("apply_ingestion", { payload: { documents: [] } })).toThrow(FixtureWriteBlocked);
    expect(() => wrapped.rpc("finish_turn", { payload: { citations: [{ section_id: "x" }] } })).toThrow(FixtureWriteBlocked);
    await expect(wrapped.rpc("finish_turn", { payload: { citations: [] } })).resolves.toBeTruthy();
    await expect(wrapped.rpc("start_turn", { p_user_id: "u" })).resolves.toBeTruthy();
    await expect(wrapped.rpc("audit_privileges")).resolves.toBeTruthy();
    expect(calls).toEqual(["rpc.finish_turn", "rpc.start_turn", "rpc.audit_privileges"]);
  });
  it("allows reads of protected tables and all operations on ordinary chat tables", () => {
    const { calls, wrapped } = fake();
    wrapped.from("sop_sections").select("id", { count: "exact", head: true });
    wrapped.from("citations").select("id");
    wrapped.from("chat_sessions").delete();
    wrapped.from("rate_limits").delete();
    wrapped.from("messages").select("id");
    expect(calls).toEqual(["sop_sections.select", "citations.select", "chat_sessions.delete", "rate_limits.delete", "messages.select"]);
  });
  it("is transparent for everything else on the client", () => {
    const { wrapped } = fake();
    expect(typeof wrapped.auth).toBe("object");
    vi.restoreAllMocks();
  });
});
