import { beforeAll, describe, expect, it } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { clients, type ClientsInfo } from "./helpers";
import { decodeJwt } from "../guard/target-guard";

// A12: "using the publishable key, signed in as demo-a, demo-b, and anonymous". These tests PROVE the clients that the RLS
// assertions use are real least-privilege identities, not service-role access that would make every denial meaningless.
let admin: SupabaseClient, a: SupabaseClient, b: SupabaseClient, anon: SupabaseClient, aId: string, bId: string, info: ClientsInfo;
beforeAll(async () => { ({ admin, a, b, anon, aId, bId, info } = await clients()); });

describe("the test identities are real, signed-in, least-privilege users", () => {
  it("demo-a and demo-b hold distinct 'authenticated' tokens for their own user ids (never service_role)", () => {
    const [ca, cb] = [decodeJwt(info.aToken), decodeJwt(info.bToken)];
    expect([ca.role, cb.role]).toEqual(["authenticated", "authenticated"]);
    expect([ca.sub, cb.sub]).toEqual([aId, bId]);
    expect(aId).not.toBe(bId);
    expect(info.aToken).not.toBe(info.bToken);
  });
  it("the anonymous client has no user identity", () => {
    if (info.anonToken) expect(decodeJwt(info.anonToken)).toMatchObject({ role: "anon" });                    // local: a minted anon token
    expect(info.anonToken === null ? "no session (remote)" : decodeJwt(info.anonToken).sub ?? "no subject").toMatch(/no session|no subject/);
  });
  it("only the seeding client is privileged: it can run a service-only function that demo-a, demo-b and anonymous cannot", async () => {
    expect((await admin.rpc("audit_privileges")).error).toBeNull();                                           // negative control: the harness can tell the difference
    for (const [name, c] of [["demo-a", a], ["demo-b", b], ["anonymous", anon]] as const) expect((await c.rpc("audit_privileges")).error, name).toBeTruthy();
  });
  it.skipIf(!process.env.HP_DEV_PROJECT_REF)("remote: uses the publishable key, real signed-in sessions for the configured demo emails, and a secret key only for seeding", async () => {
    expect(info.mode).toBe("remote");
    expect(info.publishableKey!.startsWith("sb_publishable_")).toBe(true);
    expect(process.env.SUPABASE_SECRET_KEY!.startsWith("sb_secret_")).toBe(true);
    expect(info.publishableKey).not.toBe(process.env.SUPABASE_SECRET_KEY);
    for (const [c, email, id] of [[a, info.aEmail, aId], [b, info.bEmail, bId]] as const) {
      const { data } = await c.auth.getSession();
      expect(data.session?.user.id).toBe(id);
      expect(data.session?.user.email?.toLowerCase()).toBe(email!.toLowerCase());
    }
    expect((await anon.auth.getSession()).data.session).toBeNull();
  });
});
