// A10 "Environments and fixture separation": the eval runner requires APP_ENV of development or eval and refuses to start when
// NEXT_PUBLIC_SUPABASE_URL equals PROD_SUPABASE_URL. Fail closed: if PROD_SUPABASE_URL is not set the prohibition cannot be
// checked, so the runner refuses (stricter than the SPEC's wording; recorded in the report to the user).
export type GuardResult = { ok: true } | { ok: false; reason: string };
const host = (u: string | undefined) => { try { return u ? new URL(u.trim()).host.toLowerCase() : null; } catch { return null; } };

export function checkEvalEnvironment(env: Record<string, string | undefined>): GuardResult {
  const appEnv = (env.APP_ENV ?? "development").trim();
  if (appEnv !== "development" && appEnv !== "eval") return { ok: false, reason: `APP_ENV must be development or eval (got ${appEnv || "empty"})` };
  const url = host(env.NEXT_PUBLIC_SUPABASE_URL);
  if (!url) return { ok: false, reason: "NEXT_PUBLIC_SUPABASE_URL is missing or not a valid URL" };
  if (!env.PROD_SUPABASE_URL?.trim()) return { ok: false, reason: "PROD_SUPABASE_URL is not set, so the production prohibition cannot be checked" };
  const prod = host(env.PROD_SUPABASE_URL);
  if (!prod) return { ok: false, reason: "PROD_SUPABASE_URL is not a valid URL" };
  if (url === prod) return { ok: false, reason: "NEXT_PUBLIC_SUPABASE_URL equals PROD_SUPABASE_URL: the evaluation runner never runs against production" };
  return { ok: true };
}
