import { createClient } from "@supabase/supabase-js";

// Scripts run outside Next.js; this mirrors lib/supabase/admin.ts without the server-only guard.
// Local stack (tests): set TEST_SERVICE_JWT instead of SUPABASE_SECRET_KEY.
export function scriptAdminClient() {
  const url = process.env.SUPABASE_URL ?? process.env.NEXT_PUBLIC_SUPABASE_URL;
  const local = process.env.TEST_SERVICE_JWT;
  const key = local ?? process.env.SUPABASE_SECRET_KEY;
  if (!url || !key) throw new Error("NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SECRET_KEY are required");
  return createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
    ...(local ? { accessToken: async () => local } : {}),
  });
}

// Offline configuration check for the evaluation preflight (reads no value into any message): is a trusted-client credential present?
export function trustedClientConfigured(env: Record<string, string | undefined> = process.env): boolean {
  return Boolean((env.TEST_SERVICE_JWT ?? env.SUPABASE_SECRET_KEY ?? "").trim());
}
