import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import { ConfigError } from "@/lib/chat/handler";
import { fakeEmbedder, type Embedder } from "@/lib/ingest/embed";
import { parseSopMarkdown } from "@/lib/ingest/parse";
import { previewToken } from "@/lib/ingest/preview";
import { handleCommit, handleDelete, handleDocumentDetail, handleListDocuments, handleListRuns, handlePreview, type AdminDeps } from "@/lib/admin/handler";
import { chain } from "./chat-fixtures";

// Route-module tests with authentication mocked, and handler tests with injected dependencies and a scripted database.
// `server-only` is neutralized because vitest does not run under the react-server condition.
vi.mock("server-only", () => ({}));
const requireAdmin = vi.fn();
vi.mock("@/lib/auth", () => ({ requireAdmin: () => requireAdmin() }));
const createAdmin = vi.fn();
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => { createAdmin(); throw new Error("secret-key client must not be created"); } }));

const enc = (s: string) => new TextEncoder().encode(s);
const doc = (n: string, extra = "") => `# SOP ${n}: Test document\n\n**Owner of this SOP:** Ops\n\n## 1. Rules\n\nRule text ${extra}\n`;
const unauthorized = () => ({ error: NextResponse.json({ error: "unauthorized" }, { status: 401 }) });
const forbidden = () => ({ error: NextResponse.json({ error: "forbidden" }, { status: 403 }) });
beforeEach(() => { requireAdmin.mockReset(); createAdmin.mockReset(); });

function upload(files: { name: string; text?: string; bytes?: Uint8Array }[], token?: string, url = "http://localhost/api/admin/commit") {
  const fd = new FormData();
  for (const f of files) fd.append("files", new File([(f.bytes ?? enc(f.text ?? "")) as BlobPart], f.name, { type: "text/markdown" }));
  if (token) fd.append("token", token);
  return new Request(url, { method: "POST", body: fd });
}
const json = (body: unknown, url = "http://localhost/api/admin/commit") =>
  new Request(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
const tokenFor = (text: string, name = "05-a.md") => previewToken([parseSopMarkdown(text, name)]);

// ---- scripted dependencies ----
function makeDeps(o: { docs?: unknown[]; sections?: unknown[]; allowed?: boolean; retryAfter?: number; rateError?: boolean; embedder?: () => Embedder;
  adminThrows?: boolean; applyError?: boolean } = {}) {
  const calls: { name: string; args: unknown }[] = [];
  const rpc = vi.fn(async (name: string, args: unknown) => {
    calls.push({ name, args });
    if (name === "rate_limit_hit") return o.rateError ? { data: null, error: { message: "boom" } }
      : { data: [{ allowed: o.allowed ?? true, retry_after: o.retryAfter ?? 0 }], error: null };
    if (name === "apply_ingestion") return o.applyError ? { data: null, error: { message: "SECRET-DB-DETAIL" } } : { data: { run_id: "run-1", removed: 1 }, error: null };
    return { data: null, error: { message: "unexpected" } };
  });
  const from = vi.fn((table: string) => chain(() => ({ data: table === "sop_documents" ? o.docs ?? [] : o.sections ?? [], error: null })));
  const admin = { rpc, from } as unknown as SupabaseClient;
  const embedder = o.embedder ?? (() => fakeEmbedder());
  const deps: AdminDeps = {
    authenticate: async () => ({ user: { id: "admin-1" }, supabase: {} as SupabaseClient }),
    admin: () => { if (o.adminThrows) throw new ConfigError("not configured"); return admin; },
    embedder, env: () => "development", commitLimit: 30, log: () => undefined,
  };
  const names = () => calls.map((c) => c.name);
  return { deps, rpc, from, calls, names };
}

describe("every admin route: 401 without a session, 403 for a non-admin, and no database or key access", () => {
  const key = { params: Promise.resolve({ key: "SOP05" }) } as never;
  const calls: [string, () => Promise<Response>][] = [
    ["GET /api/admin/documents", async () => (await import("@/app/api/admin/documents/route")).GET()],
    ["GET /api/admin/documents/[key]", async () => (await import("@/app/api/admin/documents/[key]/route")).GET(new NextRequest("http://localhost/x"), key)],
    ["POST /api/admin/documents/[key]/delete", async () => (await import("@/app/api/admin/documents/[key]/delete/route")).POST(new NextRequest("http://localhost/x", { method: "POST" }), key)],
    ["GET /api/admin/runs", async () => (await import("@/app/api/admin/runs/route")).GET()],
    ["GET /api/admin/calls", async () => (await import("@/app/api/admin/calls/route")).GET()],
    ["POST /api/admin/preview", async () => (await import("@/app/api/admin/preview/route")).POST(upload([{ name: "a.md", text: doc("5") }]))],
    ["POST /api/admin/commit", async () => (await import("@/app/api/admin/commit/route")).POST(upload([{ name: "a.md", text: doc("5") }], "t"))],
  ];
  for (const [name, call] of calls) {
    it(`${name} -> 401 when unauthenticated`, async () => {
      requireAdmin.mockResolvedValue(unauthorized());
      const res = await call();
      expect(res.status).toBe(401);
      expect(await res.json()).toEqual({ error: "unauthorized" });
      expect(createAdmin).not.toHaveBeenCalled();
    });
    it(`${name} -> 403 for a signed-in non-admin (demo-a)`, async () => {
      requireAdmin.mockResolvedValue(forbidden());
      const res = await call();
      expect(res.status).toBe(403);
      expect(await res.json()).toEqual({ error: "forbidden" });
      expect(createAdmin).not.toHaveBeenCalled();
    });
  }
  it("the commit route sets a bounded maxDuration", async () => {
    expect((await import("@/app/api/admin/commit/route")).maxDuration).toBe(60);
  });
});

describe("handlers: authentication happens before anything else", () => {
  it("a 403 stops the handler before the body is read, the configuration is touched or the database is called", async () => {
    const m = makeDeps();
    const admin = vi.fn(m.deps.admin); const embedder = vi.fn(m.deps.embedder);
    const deps: AdminDeps = { ...m.deps, admin, embedder, authenticate: async () => forbidden() };
    const bodyRead = vi.fn();
    const req = upload([{ name: "a.md", text: doc("5") }], "t");
    req.formData = (async () => { bodyRead(); throw new Error("must not read"); }) as never;
    for (const res of [await handlePreview(req, deps), await handleCommit(req, deps), await handleDelete(json({ confirm_key: "SOP05" }), deps, "SOP05"),
      await handleListDocuments(deps), await handleListRuns(deps), await handleDocumentDetail(deps, "SOP05")]) expect(res.status).toBe(403);
    expect(admin).not.toHaveBeenCalled(); expect(embedder).not.toHaveBeenCalled(); expect(m.rpc).not.toHaveBeenCalled(); expect(m.from).not.toHaveBeenCalled();
    expect(bodyRead).not.toHaveBeenCalled();
  });
});

describe("POST preview", () => {
  it("returns the diff and a token, never embeds, never writes and is not rate limited", async () => {
    const m = makeDeps(); const embedder = vi.fn(m.deps.embedder);
    const res = await handlePreview(upload([{ name: "05-a.md", text: doc("5") }], undefined, "http://localhost/api/admin/preview"), { ...m.deps, embedder });
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    const body = await res.json();
    expect(body).toMatchObject({ can_commit: true, counts: { added: 1, changed: 0, unchanged: 0 } });
    expect(body.token).toBe(tokenFor(doc("5")));
    expect(embedder).not.toHaveBeenCalled();
    expect(m.names()).toEqual([]);                 // no rpc at all: no apply_ingestion and no rate_limit_hit
  });
  it("reports rejections as data (200) with can_commit false", async () => {
    const m = makeDeps();
    const res = await handlePreview(upload([{ name: "notes.txt", text: "hi" }]), m.deps);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ can_commit: false, token: null, rejections: [{ code: "not_markdown" }] });
    expect(m.from).not.toHaveBeenCalled();
  });
  it("previews an editor change as a new version and rejects a key change", async () => {
    const stored = parseSopMarkdown(doc("5"), "05-a.md");
    const m = makeDeps({ docs: [{ id: "d1", doc_key: "SOP05", version: 1, status: "active", content_hash: stored.content_hash }],
      sections: stored.sections.map((s) => ({ document_id: "d1", section_key: s.section_key, content_hash: s.content_hash, embed_hash: s.embed_hash, embedding: [0] })) });
    const ok = await (await handlePreview(json({ doc_key: "SOP05", filename: "05-a.md", markdown: doc("5", "EDITED") }), m.deps)).json();
    expect(ok.counts.changed).toBe(1);
    expect(ok.documents[0].section_diff.changed).toEqual(["SOP05#1"]);
    const bad = await (await handlePreview(json({ doc_key: "SOP05", markdown: doc("6") }), m.deps)).json();
    expect(bad).toMatchObject({ can_commit: false, rejections: [{ code: "key_mismatch" }] });
  });
  it("503 when the server is not configured, without touching the database", async () => {
    const m = makeDeps({ adminThrows: true });
    expect((await handlePreview(upload([{ name: "05-a.md", text: doc("5") }]), m.deps)).status).toBe(503);
    expect(m.from).not.toHaveBeenCalled();
  });
});

describe("request bounds and content types", () => {
  it("413 when Content-Length already exceeds the limit (the body is not read)", async () => {
    const m = makeDeps();
    const req = new Request("http://localhost/x", { method: "POST", headers: { "Content-Type": "multipart/form-data; boundary=x", "Content-Length": String(6 * 1024 * 1024) }, body: "x" });
    expect((await handlePreview(req, m.deps)).status).toBe(413);
    expect(m.from).not.toHaveBeenCalled();
  });
  it("413 when a streamed body exceeds the limit without a Content-Length", async () => {
    const m = makeDeps();
    const chunk = new Uint8Array(1024 * 1024);
    let sent = 0;
    const body = new ReadableStream<Uint8Array>({ pull(c) { if (sent++ < 6) c.enqueue(chunk); else c.close(); } });
    const req = new Request("http://localhost/x", { method: "POST", headers: { "Content-Type": "multipart/form-data; boundary=x" }, body, duplex: "half" } as RequestInit);
    expect((await handlePreview(req, m.deps)).status).toBe(413);
    expect(m.from).not.toHaveBeenCalled();
  });
  it("415 for other content types and 400 for malformed JSON or an invalid editor body", async () => {
    const m = makeDeps();
    expect((await handlePreview(new Request("http://localhost/x", { method: "POST", headers: { "Content-Type": "text/plain" }, body: "x" }), m.deps)).status).toBe(415);
    expect((await handlePreview(new Request("http://localhost/x", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{nope" }), m.deps)).status).toBe(400);
    expect((await handlePreview(json({ doc_key: "../x", markdown: "a" }), m.deps)).status).toBe(400);
    expect((await handlePreview(json({ doc_key: "SOP05", markdown: "a", extra: 1 }), m.deps)).status).toBe(400);
    expect((await handlePreview(new Request("http://localhost/x", { method: "POST", headers: { "Content-Type": "multipart/form-data; boundary=zzz" }, body: "garbage" }), m.deps)).status).toBe(400);
  });
  it("422 for text with a lone surrogate (cannot be stored as UTF-8)", async () => {
    const m = makeDeps();
    const res = await handleCommit(json({ doc_key: "SOP05", markdown: "# SOP 5: T\n\n## 1. A\n\nbad \uD800 text", token: "t" }), m.deps);
    expect(res.status).toBe(422);
    expect((await res.json()).rejections[0].code).toBe("not_utf8");
    expect(m.from).not.toHaveBeenCalled();
  });
});

describe("POST commit", () => {
  const text = doc("5");
  it("applies a previewed batch: rate limit counted, admin id and source recorded", async () => {
    const m = makeDeps();
    const res = await handleCommit(upload([{ name: "05-a.md", text }], tokenFor(text)), m.deps);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ run_id: "run-1", added: ["SOP05"], embedded: 2 });
    expect(m.names()).toEqual(["rate_limit_hit", "apply_ingestion"]);
    expect(m.calls[0].args).toMatchObject({ p_key: "admin:h:admin-1", p_limit: 30, p_window_seconds: 3600 });
    expect((m.calls[1].args as { payload: Record<string, unknown> }).payload).toMatchObject({ admin_id: "admin-1", source: "upload" });
  });
  it("applies an editor save as source 'editor'", async () => {
    const m = makeDeps();
    const res = await handleCommit(json({ doc_key: "SOP05", filename: "05-a.md", markdown: text, token: tokenFor(text) }), m.deps);
    expect(res.status).toBe(200);
    expect((m.calls[1].args as { payload: { source: string } }).payload.source).toBe("editor");
  });
  it("400 without a preview token", async () => {
    const m = makeDeps();
    expect((await handleCommit(upload([{ name: "05-a.md", text }]), m.deps)).status).toBe(400);
    expect(m.names()).toEqual([]);
  });
  it("422 with the rejections and NO database call when any file is rejected (even if others are valid)", async () => {
    const emb = fakeEmbedder(); const embed = vi.spyOn(emb, "embed");
    const m = makeDeps({ embedder: () => emb });
    const res = await handleCommit(upload([{ name: "05-a.md", text }, { name: "bad.txt", text: "x" }], "t"), m.deps);
    expect(res.status).toBe(422);
    const body = await res.json();
    expect(body.error).toBe("rejected");
    expect(body.rejections.map((r: { code: string }) => r.code)).toEqual(["not_markdown"]);
    expect(m.names()).toEqual([]); expect(embed).not.toHaveBeenCalled(); expect(m.from).not.toHaveBeenCalled();
  });
  it("each upload rejection through the commit route changes nothing", async () => {
    const big = enc(text + "x".repeat(600 * 1024));
    const nul = Uint8Array.from([...enc(text), 0]);
    const cases: [string, { name: string; text?: string; bytes?: Uint8Array }][] = [
      ["too_large", { name: "05-a.md", bytes: big }], ["nul_byte", { name: "05-a.md", bytes: nul }],
      ["not_utf8", { name: "05-a.md", bytes: Uint8Array.from([0x23, 0x20, 0xff, 0xfe]) }],
      ["missing_h1", { name: "05-a.md", text: "## 1. A\n\nx\n" }], ["no_sections", { name: "05-a.md", text: "# SOP 5: T\n\nonly\n" }],
      ["not_markdown", { name: "05-a.txt", text }],
    ];
    for (const [code, f] of cases) {
      const m = makeDeps();
      const res = await handleCommit(upload([f], "t"), m.deps);
      expect(res.status, code).toBe(422);
      expect((await res.json()).rejections[0].code, code).toBe(code);
      expect(m.names(), code).toEqual([]);
    }
  });
  it("a reserved key is rejected when the environment is production", async () => {
    const m = makeDeps();
    const t98 = doc("98");
    const res = await handleCommit(upload([{ name: "98-x.md", text: t98 }], tokenFor(t98, "98-x.md")), { ...m.deps, env: () => "production" });
    expect(res.status).toBe(422);
    expect((await res.json()).rejections[0].code).toBe("reserved_key");
    expect(m.names()).toEqual([]);
  });
  it("409 when the content no longer matches the previewed token", async () => {
    const m = makeDeps();
    const res = await handleCommit(upload([{ name: "05-a.md", text }], tokenFor(doc("5", "other"))), m.deps);
    expect(res.status).toBe(409);
    expect((await res.json()).error).toBe("preview_mismatch");
    expect(m.names()).toEqual(["rate_limit_hit"]);          // refused before the database function and before any embedding
  });
  it("429 with Retry-After when the admin commit limit is reached, and nothing is applied", async () => {
    const m = makeDeps({ allowed: false, retryAfter: 120 });
    const res = await handleCommit(upload([{ name: "05-a.md", text }], tokenFor(text)), m.deps);
    expect(res.status).toBe(429);
    expect(res.headers.get("Retry-After")).toBe("120");
    expect(m.names()).toEqual(["rate_limit_hit"]);
  });
  it("fails closed (503) when the rate limiter is unavailable", async () => {
    const m = makeDeps({ rateError: true });
    expect((await handleCommit(upload([{ name: "05-a.md", text }], tokenFor(text)), m.deps)).status).toBe(503);
    expect(m.names()).toEqual(["rate_limit_hit"]);
  });
  it("503 with no database call when embeddings are not configured", async () => {
    const m = makeDeps({ embedder: () => { throw new ConfigError("OPENAI_API_KEY is not set"); } });
    expect((await handleCommit(upload([{ name: "05-a.md", text }], tokenFor(text)), m.deps)).status).toBe(503);
    expect(m.from).not.toHaveBeenCalled();
  });
  it("502 when embedding fails, before the database function is called, with no provider detail in the body", async () => {
    const failing: Embedder = { model: "x", embed: async () => { throw new Error("embedding request failed (status 500) SECRET-PROVIDER-DETAIL"); } };
    const m = makeDeps({ embedder: () => failing });
    const res = await handleCommit(upload([{ name: "05-a.md", text }], tokenFor(text)), m.deps);
    expect(res.status).toBe(502);
    expect(JSON.stringify(await res.json())).not.toContain("SECRET");
    expect(m.names()).not.toContain("apply_ingestion");
  });
  it("500 with a generic message when the database function fails (no database detail leaks)", async () => {
    const m = makeDeps({ applyError: true });
    const res = await handleCommit(upload([{ name: "05-a.md", text }], tokenFor(text)), m.deps);
    expect(res.status).toBe(500);
    expect(JSON.stringify(await res.json())).not.toContain("SECRET-DB-DETAIL");
  });
});

describe("POST delete", () => {
  const del = (m: ReturnType<typeof makeDeps>, body: unknown, key = "SOP05") => handleDelete(json(body, "http://localhost/d"), m.deps, key);
  it("soft-deletes an active document after explicit confirmation", async () => {
    const m = makeDeps({ docs: [{ status: "active" }] });
    const res = await del(m, { confirm_key: "SOP05" });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ doc_key: "SOP05", run_id: "run-1" });
    expect(m.names()).toEqual(["rate_limit_hit", "apply_ingestion"]);
    expect((m.calls[1].args as { payload: Record<string, unknown> }).payload).toMatchObject({ source: "delete", deletes: ["SOP05"], admin_id: "admin-1" });
  });
  it("400 without or with the wrong confirmation, and nothing is touched", async () => {
    for (const body of [{}, { confirm_key: "SOP06" }, { confirm_key: "SOP05", extra: 1 }]) {
      const m = makeDeps({ docs: [{ status: "active" }] });
      expect((await del(m, body)).status).toBe(400);
      expect(m.names()).toEqual([]); expect(m.from).not.toHaveBeenCalled();
    }
  });
  it("404 for an unknown or malformed key and 409 for a document that is not active", async () => {
    expect((await del(makeDeps({ docs: [] }), { confirm_key: "SOP05" })).status).toBe(404);
    expect((await del(makeDeps(), { confirm_key: "../x" }, "../x")).status).toBe(404);
    const gone = makeDeps({ docs: [{ status: "deleted" }] });
    expect((await del(gone, { confirm_key: "SOP05" })).status).toBe(409);
    expect(gone.names()).toEqual(["rate_limit_hit"]);       // no apply_ingestion
  });
  it("429 when the commit limit is reached", async () => {
    const m = makeDeps({ docs: [{ status: "active" }], allowed: false, retryAfter: 30 });
    const res = await del(m, { confirm_key: "SOP05" });
    expect(res.status).toBe(429);
    expect(res.headers.get("Retry-After")).toBe("30");
    expect(m.names()).toEqual(["rate_limit_hit"]);
  });
});

describe("cross-site requests are refused before any work", () => {
  const withHeaders = (r: Request, h: Record<string, string>) => new Request(r.url, { method: r.method, headers: { ...Object.fromEntries(r.headers), ...h }, body: r.body, duplex: "half" } as RequestInit);
  const attempts: [string, Record<string, string>][] = [["Sec-Fetch-Site: cross-site", { "sec-fetch-site": "cross-site" }], ["Sec-Fetch-Site: same-site", { "sec-fetch-site": "same-site" }],
    ["a foreign Origin", { origin: "https://evil.example" }]];
  for (const [name, h] of attempts) {
    it(`preview, commit and delete return 403 for ${name}, with no body read and no database call`, async () => {
      const m = makeDeps();
      const mk = () => json({ doc_key: "SOP05", markdown: doc("5"), token: "t", confirm_key: "SOP05" });
      for (const res of [await handlePreview(withHeaders(mk(), h), m.deps), await handleCommit(withHeaders(mk(), h), m.deps), await handleDelete(withHeaders(mk(), h), m.deps, "SOP05")]) {
        expect(res.status).toBe(403);
        expect((await res.json()).error).toBe("cross_site_request");
      }
      expect(m.from).not.toHaveBeenCalled(); expect(m.rpc).not.toHaveBeenCalled();
    });
  }
  it("same-origin requests pass (matching Origin, Sec-Fetch-Site same-origin)", async () => {
    const m = makeDeps();
    const req = new Request("http://localhost/api/admin/preview", { method: "POST", headers: { "Content-Type": "application/json", origin: "http://localhost", "sec-fetch-site": "same-origin" },
      body: JSON.stringify({ doc_key: "SOP05", markdown: doc("5") }) });
    expect((await handlePreview(req, m.deps)).status).toBe(200);
  });
  it("the check comes after authentication: an unauthenticated cross-site request still gets 401", async () => {
    const m = makeDeps();
    const deps: AdminDeps = { ...m.deps, authenticate: async () => unauthorized() };
    const res = await handleCommit(new Request("http://localhost/x", { method: "POST", headers: { "sec-fetch-site": "cross-site", "Content-Type": "application/json" }, body: "{}" }), deps);
    expect(res.status).toBe(401);
  });
});

describe("read handlers (user-scoped client, RLS decides)", () => {
  const userDeps = (from: (t: string) => unknown): AdminDeps => ({ ...makeDeps().deps, authenticate: async () => ({ user: { id: "admin-1" }, supabase: { from } as unknown as SupabaseClient }) });
  it("lists one row per document key (the latest version) with its section count", async () => {
    const rows = [
      { id: "b2", doc_key: "SOP02", title: "Two", owner: "o", last_reviewed: "2026-01-01", version: 2, status: "active", source_filename: "02.md", created_at: "2026-12-02T10:00:00Z", superseded_at: null },
      { id: "b1", doc_key: "SOP02", title: "Two old", owner: "o", last_reviewed: null, version: 1, status: "superseded", source_filename: "02.md", created_at: "2026-12-01T10:00:00Z", superseded_at: "2026-12-02T10:00:00Z" },
      { id: "c1", doc_key: "SOP03", title: "Three", owner: null, last_reviewed: null, version: 1, status: "deleted", source_filename: null, created_at: "2026-12-01T09:00:00Z", superseded_at: "2026-12-03T09:00:00Z" },
    ];
    const from = (t: string) => chain(() => t === "sop_documents" ? { data: rows, error: null } : { data: null, error: null, count: 7 });
    const body = await (await handleListDocuments(userDeps(from))).json();
    expect(body.documents).toHaveLength(2);
    expect(body.documents[0]).toMatchObject({ doc_key: "SOP02", version: 2, section_count: 7, status: "active", updated_at: "2026-12-02T10:00:00Z" });
    expect(body.documents[1]).toMatchObject({ doc_key: "SOP03", status: "deleted", updated_at: "2026-12-03T09:00:00Z" });   // updated = deletion time
  });
  it("returns version history with the latest Markdown and the creating admin's email", async () => {
    let docCalls = 0;
    const versions = [
      { id: "v2", doc_key: "SOP02", title: "Two", version: 2, status: "active", content_hash: "h2", source_filename: "02.md", created_at: "2026-12-02T10:00:00Z", superseded_at: null, created_by: "u1" },
      { id: "v1", doc_key: "SOP02", title: "Two", version: 1, status: "superseded", content_hash: "h1", source_filename: "02.md", created_at: "2026-12-01T10:00:00Z", superseded_at: "2026-12-02T10:00:00Z", created_by: null },
    ];
    const from = (t: string) => chain(() => {
      if (t === "sop_documents") return ++docCalls === 1 ? { data: versions, error: null } : { data: { raw_markdown: "# SOP 2: Two" }, error: null };
      if (t === "profiles") return { data: [{ id: "u1", email: "admin@example.test" }], error: null };
      return { data: null, error: null, count: 4 };
    });
    const body = await (await handleDocumentDetail(userDeps(from), "SOP02")).json();
    expect(body.document).toMatchObject({ doc_key: "SOP02", latest_version: 2, raw_markdown: "# SOP 2: Two" });
    expect(body.document.versions.map((v: { version: number; created_by_email: string | null; section_count: number }) => [v.version, v.created_by_email, v.section_count]))
      .toEqual([[2, "admin@example.test", 4], [1, null, 4]]);
  });
  it("404 for an unknown document and 500 (generic) when a query fails", async () => {
    expect((await handleDocumentDetail(userDeps(() => chain(() => ({ data: [], error: null }))), "SOP99")).status).toBe(404);
    const res = await handleListDocuments(userDeps(() => chain(() => ({ data: null, error: { message: "SECRET-DB-DETAIL" } }))));
    expect(res.status).toBe(500);
    expect(JSON.stringify(await res.json())).not.toContain("SECRET");
  });
  it("lists ingestion runs, newest first, tolerating missing summary fields", async () => {
    const runs = [
      { id: "r2", admin_id: "u1", source: "upload", status: "applied", created_at: "2026-12-02T10:00:00Z", summary: { added: 1, changed: 2, removed: 0, embedded: 3, reused: 9, unchanged: ["SOP01"], warnings: ["w"] } },
      { id: "r1", admin_id: null, source: "folder", status: "no_changes", created_at: "2026-12-01T10:00:00Z", summary: null },
    ];
    const from = (t: string) => chain(() => t === "ingestion_runs" ? { data: runs, error: null } : { data: [{ id: "u1", email: "admin@example.test" }], error: null });
    const body = await (await handleListRuns(userDeps(from))).json();
    expect(body.runs[0]).toMatchObject({ id: "r2", admin_email: "admin@example.test", added: 1, changed: 2, embedded: 3, reused: 9, unchanged: ["SOP01"], warnings: ["w"] });
    expect(body.runs[1]).toMatchObject({ id: "r1", admin_email: null, added: 0, unchanged: [], warnings: [] });
  });
});
