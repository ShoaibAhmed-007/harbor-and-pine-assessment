import type { SupabaseClient } from "@supabase/supabase-js";

// A10 distributed rate limiting through public.rate_limit_hit, called with the secret-key client.
// Buckets: chat per user 10/min and 150/hour (chat:m:{uid}, chat:h:{uid}); chat global 600/hour (chat:global).
export interface RateLimitConfig { perMinute: number; perHour: number; globalPerHour: number }

function posInt(env: Record<string, string | undefined>, name: string, fallback: number): number {
  const raw = env[name];
  if (raw === undefined || raw.trim() === "") return fallback;
  const v = Number(raw);
  if (!Number.isInteger(v) || v < 1) throw new Error(`${name} must be a positive integer`);
  return v;
}
export function rateLimitConfig(env: Record<string, string | undefined> = process.env): RateLimitConfig {
  return {
    perMinute: posInt(env, "RATE_LIMIT_CHAT_PER_MINUTE", 10),
    perHour: posInt(env, "RATE_LIMIT_CHAT_PER_HOUR", 150),
    globalPerHour: posInt(env, "RATE_LIMIT_CHAT_GLOBAL_PER_HOUR", 600),
  };
}

export class RateLimitUnavailable extends Error {
  constructor() { super("rate limiter unavailable"); this.name = "RateLimitUnavailable"; }
}
export type RateLimitResult = { allowed: true } | { allowed: false; retryAfter: number };

// Every bucket is hit on every call (the SQL function increments before comparing), so a denied request still counts.
// The limiter fails closed: if it cannot be reached the request is refused rather than allowed unmetered.
export async function checkChatRateLimit(admin: SupabaseClient, userId: string, cfg: RateLimitConfig): Promise<RateLimitResult> {
  const buckets: [string, number, number][] = [
    [`chat:m:${userId}`, cfg.perMinute, 60],
    [`chat:h:${userId}`, cfg.perHour, 3600],
    ["chat:global", cfg.globalPerHour, 3600],
  ];
  let retryAfter = 0;
  for (const [key, limit, windowSeconds] of buckets) {
    const { data, error } = await admin.rpc("rate_limit_hit", { p_key: key, p_limit: limit, p_window_seconds: windowSeconds });
    const row = Array.isArray(data) ? data[0] : data;
    if (error || !row || typeof row.allowed !== "boolean") throw new RateLimitUnavailable();
    if (!row.allowed) retryAfter = Math.max(retryAfter, Number(row.retry_after) || 1);
  }
  return retryAfter > 0 ? { allowed: false, retryAfter } : { allowed: true };
}

// A10: admin commits 30 per hour per admin (bucket admin:h:{uid}). Parse and diff previews are NOT counted; only commits and
// soft deletes call this. Same fail-closed semantics as the chat buckets.
export function adminCommitLimit(env: Record<string, string | undefined> = process.env): number {
  return posInt(env, "RATE_LIMIT_ADMIN_COMMITS_PER_HOUR", 30);
}
export async function checkAdminCommitRateLimit(admin: SupabaseClient, adminId: string, limit: number): Promise<RateLimitResult> {
  const { data, error } = await admin.rpc("rate_limit_hit", { p_key: `admin:h:${adminId}`, p_limit: limit, p_window_seconds: 3600 });
  const row = Array.isArray(data) ? data[0] : data;
  if (error || !row || typeof row.allowed !== "boolean") throw new RateLimitUnavailable();
  return row.allowed ? { allowed: true } : { allowed: false, retryAfter: Math.max(1, Number(row.retry_after) || 1) };
}
