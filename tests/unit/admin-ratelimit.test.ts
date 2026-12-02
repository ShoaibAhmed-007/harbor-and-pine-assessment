import { describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { RateLimitUnavailable, adminCommitLimit, checkAdminCommitRateLimit } from "@/lib/chat/ratelimit";

// A10: admin commits 30 per hour per admin (bucket admin:h:{uid}); fails closed like the chat buckets.
const client = (reply: { data: unknown; error: unknown }) => {
  const rpc = vi.fn(async () => reply);
  return { rpc, admin: { rpc } as unknown as SupabaseClient };
};

describe("admin commit rate limit", () => {
  it("defaults to 30 per hour and reads RATE_LIMIT_ADMIN_COMMITS_PER_HOUR; rejects bad values", () => {
    expect(adminCommitLimit({})).toBe(30);
    expect(adminCommitLimit({ RATE_LIMIT_ADMIN_COMMITS_PER_HOUR: "5" })).toBe(5);
    expect(adminCommitLimit({ RATE_LIMIT_ADMIN_COMMITS_PER_HOUR: " " })).toBe(30);
    for (const bad of ["0", "-1", "abc", "1.5"]) expect(() => adminCommitLimit({ RATE_LIMIT_ADMIN_COMMITS_PER_HOUR: bad })).toThrow(/positive integer/);
  });
  it("hits the per-admin hourly bucket and reports allowed or the wait", async () => {
    const ok = client({ data: [{ allowed: true, retry_after: 0 }], error: null });
    expect(await checkAdminCommitRateLimit(ok.admin, "u1", 30)).toEqual({ allowed: true });
    expect(ok.rpc).toHaveBeenCalledWith("rate_limit_hit", { p_key: "admin:h:u1", p_limit: 30, p_window_seconds: 3600 });
    const no = client({ data: [{ allowed: false, retry_after: 90 }], error: null });
    expect(await checkAdminCommitRateLimit(no.admin, "u1", 30)).toEqual({ allowed: false, retryAfter: 90 });
  });
  it("fails closed when the limiter errors or returns nothing usable", async () => {
    for (const reply of [{ data: null, error: { message: "x" } }, { data: [], error: null }, { data: [{ allowed: "yes" }], error: null }]) {
      await expect(checkAdminCommitRateLimit(client(reply).admin, "u1", 30)).rejects.toBeInstanceOf(RateLimitUnavailable);
    }
  });
});
