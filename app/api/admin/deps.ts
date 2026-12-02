import "server-only";
import { requireAdmin } from "@/lib/auth";
import { appEnv } from "@/lib/env";
import { ConfigError } from "@/lib/chat/handler";
import { adminCommitLimit } from "@/lib/chat/ratelimit";
import { openAiEmbedder } from "@/lib/ingest/embed";
import { createAdminClient } from "@/lib/supabase/admin";
import type { AdminDeps } from "@/lib/admin/handler";

// Production wiring for the admin API. This module (under app/api/admin) is where the secret-key client is created for the
// admin routes, which keeps the A10 import boundary intact. Every call is made only after requireAdmin has returned 401/403.
export function productionAdminDeps(): AdminDeps {
  return {
    authenticate: requireAdmin,
    admin: () => {
      try { return createAdminClient(); } catch { throw new ConfigError("secret-key client is not configured"); }
    },
    embedder: () => {
      const apiKey = process.env.OPENAI_API_KEY;
      if (!apiKey) throw new ConfigError("OPENAI_API_KEY is not set");
      return openAiEmbedder({ apiKey, model: process.env.OPENAI_EMBEDDING_MODEL || "text-embedding-3-small" });
    },
    env: () => {
      try { return appEnv(); } catch { throw new ConfigError("APP_ENV is invalid"); }
    },
    commitLimit: adminCommitLimit(),
  };
}
