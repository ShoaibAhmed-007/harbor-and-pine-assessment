import { randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";

// rate_limit_hit buckets by floor(now() / window) using the DATABASE clock, so a test that makes several hits can straddle a
// window boundary and see the counter reset. The database reports how long the current window has left (retry_after), so the
// test waits on THAT clock until at least `minRoom` seconds remain, instead of guessing from the client's wall clock.
export async function ensureWindowRoom(admin: SupabaseClient, windowSeconds: number, minRoom = 8): Promise<void> {
  const key = `probe:${randomUUID()}`;
  try {
    const { data, error } = await admin.rpc("rate_limit_hit", { p_key: key, p_limit: 1_000_000, p_window_seconds: windowSeconds });
    if (error || !data?.[0]) throw new Error("window probe failed");
    const left = Number(data[0].retry_after);
    if (left < minRoom) await new Promise((r) => setTimeout(r, (left + 1) * 1000));
  } finally {
    await admin.from("rate_limits").delete().eq("key", key);
  }
}
