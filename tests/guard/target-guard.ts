// Fail-closed guard for every RLS and integration test entry point. These suites create fixtures (reserved keys SOP97/SOP98),
// sessions and rate-limit rows, and soft-deleted documents are never removed, so a run against hp-prod would permanently
// break `check-index` in production. The guard therefore REFUSES unless the target is positively identified as either
//   - the local stack (TEST_JWT_SECRET set, every Supabase URL on a loopback host), or
//   - exactly the explicitly configured hp-dev project (HP_DEV_PROJECT_REF), with the production target configured so the
//     prohibition is checkable (PROD_SUPABASE_URL) and different.
// There is deliberately NO override: no environment variable relaxes any rule here. tests/unit/test-target-guard.test.ts
// asserts that, and that every entry point calls this guard.

export type GuardResult = { ok: true; mode: "local" | "remote"; host: string } | { ok: false; reason: string };
type Env = Record<string, string | undefined>;

const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);
const REF = /^[a-z0-9]{10,30}$/;

function parse(raw: string): URL | null {
  try { return new URL(raw.trim()); } catch { return null; }
}
const nonEmpty = (v: string | undefined) => (v ?? "").trim() !== "";

export function checkTestTarget(env: Env): GuardResult {
  const no = (reason: string): GuardResult => ({ ok: false, reason });

  if ((env.APP_ENV ?? "").trim().toLowerCase() === "production") return no("APP_ENV is production");

  // Every URL the tests or the code under test may use must be present-and-valid; a conflicting second URL is not ignored.
  const urls = ["SUPABASE_URL", "NEXT_PUBLIC_SUPABASE_URL"].filter((k) => nonEmpty(env[k])).map((k) => ({ k, raw: env[k]!.trim() }));
  if (!urls.length) return no("no Supabase URL configured, so the target cannot be identified");
  const parsed: { k: string; u: URL }[] = [];
  for (const { k, raw } of urls) {
    const u = parse(raw);
    if (!u) return no(`${k} is not a valid URL`);
    if (u.username || u.password) return no(`${k} contains credentials`);
    if (u.protocol !== "https:" && u.protocol !== "http:") return no(`${k} must be http(s)`);
    parsed.push({ k, u });
  }

  // Hard prohibition: never the production project, however the tests were started.
  if (nonEmpty(env.PROD_SUPABASE_URL)) {
    const prod = parse(env.PROD_SUPABASE_URL!);
    if (!prod) return no("PROD_SUPABASE_URL is not a valid URL");
    for (const { k, u } of parsed) if (u.hostname.toLowerCase() === prod.hostname.toLowerCase()) return no(`${k} is the production target`);
  }
  if (nonEmpty(env.PROD_PROJECT_REF)) {
    const prodRef = env.PROD_PROJECT_REF!.trim().toLowerCase();
    for (const { k, u } of parsed) if (u.hostname.toLowerCase().startsWith(`${prodRef}.`)) return no(`${k} is the production project`);
    if ((env.HP_DEV_PROJECT_REF ?? "").trim().toLowerCase() === prodRef) return no("HP_DEV_PROJECT_REF equals the production project reference");
  }

  // Local stack.
  if (nonEmpty(env.TEST_JWT_SECRET)) {
    for (const { k, u } of parsed) if (!LOOPBACK.has(u.hostname.toLowerCase())) return no(`${k} is not a loopback address but TEST_JWT_SECRET selects the local stack`);
    return { ok: true, mode: "local", host: parsed[0].u.host };
  }

  // Remote: exactly the configured hp-dev project, positively identified, with the production prohibition checkable.
  const ref = (env.HP_DEV_PROJECT_REF ?? "").trim();
  if (!ref) return no("HP_DEV_PROJECT_REF is not set, so hp-dev cannot be positively identified");
  if (!REF.test(ref)) return no("HP_DEV_PROJECT_REF is not a valid project reference");
  if (!nonEmpty(env.PROD_SUPABASE_URL)) return no("PROD_SUPABASE_URL is not set, so the production prohibition cannot be checked");
  const expectedHost = `${ref}.supabase.co`;
  for (const { k, u } of parsed) {
    if (u.protocol !== "https:") return no(`${k} must be https`);
    if (u.port) return no(`${k} must not specify a port`);
    if (u.hostname.toLowerCase() !== expectedHost) return no(`${k} does not match the configured hp-dev project`);
  }
  return { ok: true, mode: "remote", host: expectedHost };
}

export function assertSafeTestTarget(env: Env = process.env): { mode: "local" | "remote"; host: string } {
  const r = checkTestTarget(env);
  if (!r.ok) throw new Error(`Refusing to run RLS/integration tests: ${r.reason}.`);   // reason names variables, never values
  return { mode: r.mode, host: r.host };
}

// Positive identification of the project the CREDENTIALS belong to: a signed-in user's access token carries the issuer
// https://<ref>.supabase.co/auth/v1. A token from any other project (for example hp-prod demo credentials in the dev
// variables) is refused.
export function assertTokenIssuer(accessToken: string, expectedRef: string): void {
  let iss: unknown;
  try { iss = JSON.parse(Buffer.from(accessToken.split(".")[1] ?? "", "base64url").toString()).iss; } catch { iss = undefined; }
  const host = typeof iss === "string" ? parse(iss)?.hostname.toLowerCase() : undefined;
  if (host !== `${expectedRef.toLowerCase()}.supabase.co`) throw new Error("Refusing to run: the signed-in session does not belong to the configured hp-dev project.");
}

export function decodeJwt(token: string): Record<string, unknown> {
  return JSON.parse(Buffer.from(token.split(".")[1] ?? "", "base64url").toString());
}

const SECURE_SSLMODES = new Set(["require", "verify-ca", "verify-full"]);

// Database identity for operations that connect with psql (migrations). Uses the standard libpq variables so no password ever appears
// in a command line. Same posture as checkTestTarget: the API target must already pass, and the database host/user must positively
// identify the SAME hp-dev project, must not contain the production reference, and must request TLS explicitly (remote only; the loopback local stack is exempt).
export function checkDatabaseTarget(env: Env): GuardResult {
  const no = (reason: string): GuardResult => ({ ok: false, reason });
  const api = checkTestTarget(env);
  if (!api.ok) return api;
  const host = (env.PGHOST ?? "").trim().toLowerCase(), user = (env.PGUSER ?? "").trim().toLowerCase();
  if (!host) return no("PGHOST is not set, so the database cannot be identified");
  const prodRefs = new Set<string>();
  if (nonEmpty(env.PROD_PROJECT_REF)) prodRefs.add(env.PROD_PROJECT_REF!.trim().toLowerCase());
  const prodUrl = nonEmpty(env.PROD_SUPABASE_URL) ? parse(env.PROD_SUPABASE_URL!) : null;
  if (prodUrl) prodRefs.add(prodUrl.hostname.toLowerCase().split(".")[0]);
  for (const r of prodRefs) if (r && (host.includes(r) || user.includes(r))) return no("PGHOST or PGUSER contains the production project reference");
  if (api.mode === "local") return LOOPBACK.has(host) ? { ok: true, mode: "local", host } : no("PGHOST is not a loopback address but the local stack is selected");
  const ref = env.HP_DEV_PROJECT_REF!.trim().toLowerCase();
  const direct = host === `db.${ref}.supabase.co`;
  const pooled = host.endsWith(".pooler.supabase.com") && user === `postgres.${ref}`;
  if (!direct && !pooled) return no("PGHOST/PGUSER do not identify the configured hp-dev project");
  // TLS must be requested EXPLICITLY. libpq's default is `prefer` (silently falls back to plaintext), so a missing or empty value is refused
  // too. Matching is exact, as libpq does it: no trimming, no case folding. The reason never echoes the value.
  if (!SECURE_SSLMODES.has(env.PGSSLMODE ?? "")) return no("PGSSLMODE must be set explicitly to require, verify-ca or verify-full");
  return { ok: true, mode: "remote", host };
}
