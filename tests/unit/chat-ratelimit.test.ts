import { describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { RateLimitUnavailable, checkChatRateLimit, rateLimitConfig } from "@/lib/chat/ratelimit";

const cfg = { perMinute: 10, perHour: 150, globalPerHour: 600 };
const admin = (answers: unknown[]) => {
  let i = 0;
  const rpc = vi.fn(async () => ({ data: answers[i++], error: null }));
  return { rpc, client: { rpc } as unknown as SupabaseClient };
};

describe("rate limit configuration", () => {
  it("defaults to the A10 values and reads RATE_LIMIT_* overrides", () => {
    expect(rateLimitConfig({})).toEqual(cfg);
    expect(rateLimitConfig({ RATE_LIMIT_CHAT_PER_MINUTE: "3", RATE_LIMIT_CHAT_PER_HOUR: "20", RATE_LIMIT_CHAT_GLOBAL_PER_HOUR: "50" })).toEqual({ perMinute: 3, perHour: 20, globalPerHour: 50 });
    expect(rateLimitConfig({ RATE_LIMIT_CHAT_PER_MINUTE: "" }).perMinute).toBe(10);
  });
  it("rejects zero, negative, fractional and non-numeric values", () => {
    for (const v of ["0", "-1", "1.5", "abc"]) expect(() => rateLimitConfig({ RATE_LIMIT_CHAT_PER_HOUR: v }), v).toThrow(/RATE_LIMIT_CHAT_PER_HOUR/);
  });
});

describe("checkChatRateLimit", () => {
  it("hits the three A10 buckets with the right keys, limits and windows", async () => {
    const a = admin([[{ allowed: true, retry_after: 1 }], [{ allowed: true, retry_after: 1 }], [{ allowed: true, retry_after: 1 }]]);
    expect(await checkChatRateLimit(a.client, "user-1", cfg)).toEqual({ allowed: true });
    expect(a.rpc.mock.calls).toEqual([
      ["rate_limit_hit", { p_key: "chat:m:user-1", p_limit: 10, p_window_seconds: 60 }],
      ["rate_limit_hit", { p_key: "chat:h:user-1", p_limit: 150, p_window_seconds: 3600 }],
      ["rate_limit_hit", { p_key: "chat:global", p_limit: 600, p_window_seconds: 3600 }],
    ]);
  });
  it("denies with the longest retry_after across denied buckets, including the global cost backstop", async () => {
    const a = admin([[{ allowed: false, retry_after: 12 }], [{ allowed: true, retry_after: 1 }], [{ allowed: false, retry_after: 340 }]]);
    expect(await checkChatRateLimit(a.client, "u", cfg)).toEqual({ allowed: false, retryAfter: 340 });
    const g = admin([[{ allowed: true, retry_after: 1 }], [{ allowed: true, retry_after: 1 }], [{ allowed: false, retry_after: 77 }]]);
    expect(await checkChatRateLimit(g.client, "u", cfg)).toEqual({ allowed: false, retryAfter: 77 });
  });
  it("fails closed on RPC errors and malformed answers", async () => {
    const bad = { rpc: vi.fn(async () => ({ data: null, error: { message: "down" } })) } as unknown as SupabaseClient;
    await expect(checkChatRateLimit(bad, "u", cfg)).rejects.toBeInstanceOf(RateLimitUnavailable);
    const weird = admin([[{ nope: 1 }]]);
    await expect(checkChatRateLimit(weird.client, "u", cfg)).rejects.toBeInstanceOf(RateLimitUnavailable);
    const empty = admin([[]]);
    await expect(checkChatRateLimit(empty.client, "u", cfg)).rejects.toBeInstanceOf(RateLimitUnavailable);
  });
});
