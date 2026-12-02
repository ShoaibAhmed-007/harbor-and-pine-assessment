import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { clients } from "../rls/helpers";

// SPEC A10: "Purge windows older than a day opportunistically." rate_limit_hit deletes rows whose window_start is older than one
// day with probability 0.02 per call. This test PROVES the existing behaviour on a real database (LOCAL STACK ONLY); it changes
// nothing. It makes up to 1,000 calls (the chance that a 2% purge never fires in 1,000 calls is about 1.7e-9) and stops as soon
// as the stale rows are gone. Only rows with the key prefix "purge-test:" are created or removed.
let admin: SupabaseClient;
const ago = (hours: number) => new Date(Date.now() - hours * 3600_000).toISOString();
const keys = async () => ((await admin.from("rate_limits").select("key, window_start").like("key", "purge-test:%")).data ?? []) as { key: string; window_start: string }[];

beforeAll(async () => { ({ admin } = await clients()); await admin.from("rate_limits").delete().like("key", "purge-test:%"); });
afterAll(async () => { await admin.from("rate_limits").delete().like("key", "purge-test:%"); });

describe("rate_limit_hit opportunistic purge (existing behaviour)", () => {
  it("eventually removes windows older than one day, and keeps newer ones", async () => {
    const rows = [
      { key: "purge-test:stale-48h", window_start: ago(48), count: 5 }, { key: "purge-test:stale-25h", window_start: ago(25), count: 5 },
      { key: "purge-test:keep-23h", window_start: ago(23), count: 5 }, { key: "purge-test:keep-1h", window_start: ago(1), count: 5 },
    ];
    expect((await admin.from("rate_limits").insert(rows)).error).toBeNull();
    let calls = 0;
    for (; calls < 1000; calls++) {
      const r = await admin.rpc("rate_limit_hit", { p_key: "purge-test:probe", p_limit: 1_000_000, p_window_seconds: 3600 });
      expect(r.error).toBeNull();
      if (calls % 25 === 24 && !(await keys()).some((k) => k.key.startsWith("purge-test:stale"))) break;
    }
    const left = (await keys()).map((k) => k.key).sort();
    expect(left).toEqual(["purge-test:keep-1h", "purge-test:keep-23h", "purge-test:probe"]);     // stale rows gone, recent rows and the live bucket kept
    expect(calls).toBeLessThan(1000);
  });

  it("does not change the allowed/denied decision or the counter semantics", async () => {
    const hit = async () => (await admin.rpc("rate_limit_hit", { p_key: "purge-test:sem", p_limit: 2, p_window_seconds: 3600 })).data?.[0] as { allowed: boolean; retry_after: number };
    const [one, two, three] = [await hit(), await hit(), await hit()];
    expect([one.allowed, two.allowed, three.allowed]).toEqual([true, true, false]);
    expect(three.retry_after).toBeGreaterThan(0);
  });
});
