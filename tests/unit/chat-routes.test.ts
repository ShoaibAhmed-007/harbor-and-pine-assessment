import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import { chain, post } from "./chat-fixtures";

// Route-module tests: the real route files with authentication mocked. `server-only` is neutralized because vitest does not
// run under the react-server condition.
vi.mock("server-only", () => ({}));
const requireUser = vi.fn();
vi.mock("@/lib/auth", () => ({ requireUser: () => requireUser() }));

const SID = "33333333-3333-4333-8333-333333333333";
const unauthorized = () => ({ error: NextResponse.json({ error: "unauthorized" }, { status: 401 }) });
const ctx = (id: string) => ({ params: Promise.resolve({ id }) }) as never;
const req = (method: string, body?: unknown) => new Request("http://localhost/api/sessions/x", { method, headers: { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) }) as never;
beforeEach(() => requireUser.mockReset());

describe("POST /api/chat route", () => {
  it("exports maxDuration = 120", async () => {
    const mod = await import("@/app/api/chat/route");
    expect(mod.maxDuration).toBe(120);
  });
  it("returns 401 JSON with no content for an unauthenticated request (G31)", async () => {
    requireUser.mockResolvedValue(unauthorized());
    const { POST } = await import("@/app/api/chat/route");
    const res = await POST(post({ question: "hi" }));
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: "unauthorized" });
  });
});

describe("GET /api/sources", () => {
  const sreq = (q: string) => new NextRequest(`http://localhost/api/sources${q}`);
  it("returns 401 when unauthenticated", async () => {
    requireUser.mockResolvedValue(unauthorized());
    const { GET } = await import("@/app/api/sources/route");
    expect((await GET(sreq(`?ids=${SID}`))).status).toBe(401);
  });
  it("validates ids: required, UUIDs only, at most 50", async () => {
    requireUser.mockResolvedValue({ user: { id: "u" }, supabase: { from: vi.fn(() => chain(() => ({ data: [], error: null }))) } as unknown as SupabaseClient });
    const { GET } = await import("@/app/api/sources/route");
    for (const q of ["", "?ids=", "?ids=abc", `?ids=${SID},nope`, `?ids=${Array.from({ length: 51 }, () => SID).join(",")}`]) expect((await GET(sreq(q))).status, q).toBe(400);
    const ok = await GET(sreq(`?ids=${SID}`));
    expect(ok.status).toBe(200);
    expect(ok.headers.get("Cache-Control")).toBe("no-store");
  });
});

describe("session routes: authentication", () => {
  it("every method returns 401 when unauthenticated", async () => {
    requireUser.mockResolvedValue(unauthorized());
    const list = await import("@/app/api/sessions/route");
    const one = await import("@/app/api/sessions/[id]/route");
    expect((await list.GET()).status).toBe(401);
    expect((await one.GET(req("GET"), ctx(SID))).status).toBe(401);
    expect((await one.PATCH(req("PATCH", { title: "x" }), ctx(SID))).status).toBe(401);
    expect((await one.DELETE(req("DELETE"), ctx(SID))).status).toBe(401);
  });
});

describe("session routes: authenticated behavior (user-scoped client)", () => {
  const authed = (supabase: unknown) => requireUser.mockResolvedValue({ user: { id: "u" }, supabase: supabase as SupabaseClient });
  const table = (r: { data: unknown; error?: unknown }) => ({ from: vi.fn(() => chain(() => ({ data: r.data, error: r.error ?? null }))) });

  it("lists sessions with no-store caching", async () => {
    authed(table({ data: [{ id: SID, title: "t", created_at: "a", updated_at: "b" }] }));
    const { GET } = await import("@/app/api/sessions/route");
    const res = await GET();
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    expect(await res.json()).toEqual({ sessions: [{ id: SID, title: "t", created_at: "a", updated_at: "b" }] });
  });
  it("treats a malformed id and a missing/foreign session identically (404)", async () => {
    authed(table({ data: null }));
    const one = await import("@/app/api/sessions/[id]/route");
    for (const id of ["not-a-uuid", "../etc/passwd", SID]) {
      const res = await one.GET(req("GET"), ctx(id));
      expect(res.status, id).toBe(404);
      expect(await res.json()).toMatchObject({ error: "session_not_found" });
    }
    expect((await one.DELETE(req("DELETE"), ctx(SID))).status).toBe(404);
    expect((await one.PATCH(req("PATCH", { title: "ok" }), ctx(SID))).status).toBe(404);
  });
  it("PATCH validates the body strictly and only ever sends the title", async () => {
    const update = vi.fn(() => chain(() => ({ data: [{ id: SID, title: "New", created_at: "a", updated_at: "b" }], error: null })));
    authed({ from: vi.fn(() => ({ update })) });
    const one = await import("@/app/api/sessions/[id]/route");
    expect((await one.PATCH(req("PATCH", { title: "" }), ctx(SID))).status).toBe(400);
    expect((await one.PATCH(req("PATCH", { title: "ok", user_id: "x" }), ctx(SID))).status).toBe(400);
    expect((await one.PATCH(req("PATCH", { title: "x".repeat(121) }), ctx(SID))).status).toBe(400);
    const bad = new Request("http://x", { method: "PATCH", body: "{nope" }) as never;
    expect((await one.PATCH(bad, ctx(SID))).status).toBe(400);
    expect(update).not.toHaveBeenCalled();
    const ok = await one.PATCH(req("PATCH", { title: "  New  " }), ctx(SID));
    expect(ok.status).toBe(200);
    expect(update).toHaveBeenCalledWith({ title: "New" });                 // nothing but the title column
  });
  it("DELETE returns 204 with no body when the session existed", async () => {
    authed(table({ data: [{ id: SID }] }));
    const one = await import("@/app/api/sessions/[id]/route");
    const res = await one.DELETE(req("DELETE"), ctx(SID));
    expect(res.status).toBe(204);
    expect(await res.text()).toBe("");
  });
  it("database failures return a safe 500 without details", async () => {
    authed(table({ data: null, error: { message: "SECRET-PROVIDER-DETAIL relation does not exist" } }));
    const { GET } = await import("@/app/api/sessions/route");
    const res = await GET();
    expect(res.status).toBe(500);
    expect(JSON.stringify(await res.json())).not.toContain("SECRET-PROVIDER-DETAIL");
  });
  it("GET returns the session with ordered messages and citations", async () => {
    let call = 0;
    authed({ from: vi.fn(() => chain(() => (call++ === 0
      ? { data: { id: SID, title: "t", created_at: "a", updated_at: "b" }, error: null }
      : { data: [{ id: "m1", role: "assistant", citations: [{ ordinal: 2 }, { ordinal: 1 }] }], error: null }))) });
    const one = await import("@/app/api/sessions/[id]/route");
    const res = await one.GET(req("GET"), ctx(SID));
    const j = await res.json() as { session: { messages: { citations: { ordinal: number }[] }[] } };
    expect(res.status).toBe(200);
    expect(j.session.messages[0].citations.map((c) => c.ordinal)).toEqual([1, 2]);
  });
});
