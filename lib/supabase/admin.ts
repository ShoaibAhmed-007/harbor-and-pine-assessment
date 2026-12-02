import "server-only";
import { createClient } from "@supabase/supabase-js";
import { publicEnv, requiredEnv } from "@/lib/env";

// Secret-key client. BYPASSES RLS. Allowed importers (enforced by tests/unit/imports.test.ts):
// lib/ingest, lib/chat, app/api/admin, app/api/health, scripts.
export function createAdminClient() {
  return createClient(publicEnv.supabaseUrl(), requiredEnv("SUPABASE_SECRET_KEY"), {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}
