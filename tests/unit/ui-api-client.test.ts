import { describe, expect, it, vi } from "vitest";
import { ApiError, CLIENT_TIMEOUT_MESSAGE, NETWORK_MESSAGE, api } from "@/lib/ui/api";
import { groupByDay } from "@/lib/ui/group";

const f = (res: Response | Error) => vi.fn(async () => { if (res instanceof Error) throw res; return res; }) as unknown as typeof fetch;
const err = async (p: Promise<unknown>) => (await p.catch((e) => e)) as ApiError;

describe("API client", () => {
  it("maps server errors to ApiError with code, fixed message, retry_after and recorded-turn ids", async () => {
    const e = await err(api.sendChat("q", null, f(Response.json({ error: "rate_limited", message: "Too many requests. Try again in 7 seconds.", retry_after: 7 }, { status: 429 }))));
    expect(e).toBeInstanceOf(ApiError);
    expect([e.status, e.code, e.message, e.isRateLimit, e.extra.retryAfter]).toEqual([429, "rate_limited", "Too many requests. Try again in 7 seconds.", true, 7]);
    const r = await err(api.sendChat("q", "s", f(Response.json({ error: "upstream_error", message: "m", session_id: "S", user_message_id: "U" }, { status: 502 }))));
    expect([r.serverRecordedTurn, r.extra.sessionId]).toEqual([true, "S"]);
    expect((await err(api.listSessions(f(Response.json({ error: "unauthorized" }, { status: 401 }))))).isUnauthorized).toBe(true);
  });
  it("falls back to the Retry-After header and to a generic message for unparseable bodies", async () => {
    const a = await err(api.sendChat("q", null, f(new Response("{}", { status: 429, headers: { "Retry-After": "9" } }))));
    expect(a.extra.retryAfter).toBe(9);
    const b = await err(api.sendChat("q", null, f(new Response("<html>gateway</html>", { status: 502 }))));
    expect([b.status, b.message]).toEqual([502, "Something went wrong. Please try again."]);
    expect(b.message).not.toContain("gateway");
  });
  it("reports network and timeout failures with their own codes", async () => {
    expect((await err(api.listSessions(f(new TypeError("fetch failed"))))).message).toBe(NETWORK_MESSAGE);
    const t = await err(api.sendChat("q", null, f(new DOMException("x", "TimeoutError"))));
    expect([t.code, t.message]).toEqual(["client_timeout", CLIENT_TIMEOUT_MESSAGE]);
  });
  it("sends the question and session id as JSON, handles 204, and encodes the sources query", async () => {
    const calls: [string, RequestInit][] = [];
    const rec = (res: () => Response) => vi.fn(async (u: string, i: RequestInit) => { calls.push([u, i]); return res(); }) as unknown as typeof fetch;
    await api.sendChat("hello", "S1", rec(() => Response.json({ session_id: "S1", user_message_id: "u", message: {} })));
    expect(JSON.parse(String(calls[0][1].body))).toEqual({ question: "hello", session_id: "S1" });
    expect(calls[0][1].method).toBe("POST");
    expect(await api.deleteSession("S1", rec(() => new Response(null, { status: 204 })))).toBeUndefined();
    await api.getSources(["a#1", "b"], rec(() => Response.json({ sources: [] })));
    expect(calls[2][0]).toBe("/api/sources?ids=a%231%2Cb");
  });
});

describe("groupByDay", () => {
  const now = new Date(2026, 11, 1, 15, 0, 0);
  const at = (daysAgo: number, id: string) => ({ id, title: id, created_at: "", updated_at: new Date(2026, 11, 1 - daysAgo, 9).toISOString() });
  it("groups newest first into Today, Yesterday, Previous 7 days and dated groups", () => {
    const g = groupByDay([at(20, "old"), at(0, "t1"), at(1, "y1"), at(3, "w1"), at(0, "t2")].map((s, i) => (i === 4 ? { ...s, updated_at: new Date(2026, 11, 1, 14).toISOString() } : s)), now);
    expect(g.map((x) => x.label)).toEqual(["Today", "Yesterday", "Previous 7 days", "Nov 11, 2026"]);
    expect(g[0].sessions.map((s) => s.id)).toEqual(["t2", "t1"]);
  });
  it("handles an empty list", () => expect(groupByDay([], now)).toEqual([]));
});
