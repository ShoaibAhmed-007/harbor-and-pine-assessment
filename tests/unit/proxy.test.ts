import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

// proxy.ts is the convenience layer (A10): anonymous page requests go to /login; API routes pass through to their own 401.
const claims = vi.hoisted(() => ({ value: null as null | { sub: string } }));
vi.mock("@supabase/ssr", () => ({ createServerClient: () => ({ auth: { getClaims: async () => ({ data: claims.value ? { claims: claims.value } : null }) } }) }));
import { proxy, config } from "@/proxy";

const req = (path: string) => new NextRequest(`http://localhost${path}`);
beforeEach(() => { claims.value = null; process.env.NEXT_PUBLIC_SUPABASE_URL = "http://localhost:1"; process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = "sb_publishable_test"; });

describe("protected-route behavior", () => {
  it("redirects anonymous page requests to /login, preserving the destination", async () => {
    const r = await proxy(req("/"));
    expect([r.status, r.headers.get("location")]).toEqual([307, "http://localhost/login"]);
    const s = await proxy(req("/settings"));
    expect(s.headers.get("location")).toBe("http://localhost/login?next=%2Fsettings");
  });
  it("lets /login and the auth callback through for anonymous visitors", async () => {
    for (const p of ["/login", "/auth/callback", "/auth/callback/x"]) expect((await proxy(req(p))).headers.get("location")).toBeNull();
  });
  it("lets API routes through (they enforce their own 401), including for anonymous callers", async () => {
    for (const p of ["/api/chat", "/api/sessions", "/api/sources"]) expect((await proxy(req(p))).headers.get("location")).toBeNull();
  });
  it("lets a signed-in user reach the chat", async () => {
    claims.value = { sub: "user-1" };
    expect((await proxy(req("/"))).headers.get("location")).toBeNull();
  });
  it("fails closed when Supabase is not configured: pages redirect to /login", async () => {
    delete process.env.NEXT_PUBLIC_SUPABASE_URL;
    expect((await proxy(req("/"))).status).toBe(307);
  });
  it("matcher skips only static assets and the public health route", () => {
    const re = new RegExp(`^${config.matcher[0]}$`);
    for (const p of ["/", "/login", "/api/chat", "/api/sources"]) expect(re.test(p), p).toBe(true);
    for (const p of ["/_next/static/x.js", "/favicon.ico", "/api/health"]) expect(re.test(p), p).toBe(false);
  });
});
