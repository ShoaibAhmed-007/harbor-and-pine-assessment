import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { createHmac } from "node:crypto";
import { assertSafeTestTarget, assertTokenIssuer } from "../guard/target-guard";

// Two modes (the guard in tests/guard decides which is allowed; there is no override):
//  remote (hp-dev): SUPABASE_URL or NEXT_PUBLIC_SUPABASE_URL = https://<HP_DEV_PROJECT_REF>.supabase.co, HP_DEV_PROJECT_REF, PROD_SUPABASE_URL,
//                   NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY (sb_publishable_...), SUPABASE_SECRET_KEY (sb_secret_..., used only to seed and clean up),
//                   DEMO_A_EMAIL/DEMO_A_PASSWORD, DEMO_B_EMAIL/DEMO_B_PASSWORD (real signed-in users)
//  local (Postgres + PostgREST behind tests/rls/local-proxy.mjs): SUPABASE_URL (loopback), TEST_JWT_SECRET,
//                   TEST_USER_A_ID, TEST_USER_B_ID (rows must exist in auth.users)
const url = process.env.SUPABASE_URL ?? process.env.NEXT_PUBLIC_SUPABASE_URL ?? "";

function b64(s: string | Buffer) {
  return Buffer.from(s).toString("base64url");
}
function mint(role: string, sub?: string) {
  const header = b64(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const body = b64(JSON.stringify({ role, sub, exp: Math.floor(Date.now() / 1000) + 3600 }));
  const sig = createHmac("sha256", process.env.TEST_JWT_SECRET!).update(`${header}.${body}`).digest("base64url");
  return `${header}.${body}.${sig}`;
}
const noAuth = { auth: { persistSession: false, autoRefreshToken: false } } as const;

// What the clients actually are, so tests can PROVE they are not service-role clients.
export interface ClientsInfo {
  mode: "local" | "remote";
  aToken: string; bToken: string;
  anonToken: string | null;                 // null in remote mode: the anonymous client has no session at all
  publishableKey: string | null;            // remote only
  aEmail: string | null; bEmail: string | null;
}

export async function clients(): Promise<{
  admin: SupabaseClient; a: SupabaseClient; b: SupabaseClient; anon: SupabaseClient; aId: string; bId: string; info: ClientsInfo;
}> {
  const target = assertSafeTestTarget(process.env);          // fail closed before any client is created
  if (!url) throw new Error("SUPABASE_URL is required for RLS tests");
  if (target.mode === "local") {
    const aId = process.env.TEST_USER_A_ID!, bId = process.env.TEST_USER_B_ID!;
    const as = (token: string) => createClient(url, token, { ...noAuth, accessToken: async () => token });
    const [aT, bT, anT] = [mint("authenticated", aId), mint("authenticated", bId), mint("anon")];
    return { admin: as(mint("service_role")), a: as(aT), b: as(bT), anon: as(anT), aId, bId,
      info: { mode: "local", aToken: aT, bToken: bT, anonToken: anT, publishableKey: null, aEmail: null, bEmail: null } };
  }
  const pub = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ?? "";
  const secret = process.env.SUPABASE_SECRET_KEY ?? "";
  if (!pub.startsWith("sb_publishable_")) throw new Error("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY must be a sb_publishable_ key");
  if (!secret.startsWith("sb_secret_")) throw new Error("SUPABASE_SECRET_KEY must be a sb_secret_ key");
  const ref = process.env.HP_DEV_PROJECT_REF!.trim();
  const signIn = async (email: string, password: string) => {
    const c = createClient(url, pub, noAuth);
    const { data, error } = await c.auth.signInWithPassword({ email, password });
    if (error || !data.session) throw new Error(`sign-in failed for ${email}`);       // never echo the provider's message
    assertTokenIssuer(data.session.access_token, ref);                                // the credentials must belong to hp-dev
    return { c, id: data.user.id, token: data.session.access_token };
  };
  const A = await signIn(process.env.DEMO_A_EMAIL!, process.env.DEMO_A_PASSWORD!);
  const B = await signIn(process.env.DEMO_B_EMAIL!, process.env.DEMO_B_PASSWORD!);
  return { admin: createClient(url, secret, noAuth), a: A.c, b: B.c, anon: createClient(url, pub, noAuth), aId: A.id, bId: B.id,
    info: { mode: "remote", aToken: A.token, bToken: B.token, anonToken: null, publishableKey: pub,
      aEmail: process.env.DEMO_A_EMAIL!, bEmail: process.env.DEMO_B_EMAIL! } };
}

export const vec = (x: number) => Array.from({ length: 1536 }, (_, i) => (i === 0 ? x : 0.01));
