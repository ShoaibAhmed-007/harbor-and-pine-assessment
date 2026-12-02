import "server-only";
import { requireUser } from "@/lib/auth";
import { createAdminClient } from "@/lib/supabase/admin";
import { openAiEmbedder } from "@/lib/ingest/embed";
import { chatModelFromEnv } from "@/lib/rag/generate";
import { verifierModelFromEnv } from "@/lib/rag/verifier";
import { EMBED_TIMEOUT_MS } from "@/lib/rag/pipeline";
import { ConfigError, type ChatDeps } from "./handler";
import { rateLimitConfig } from "./ratelimit";

// Production wiring for POST /api/chat. This module (under lib/chat) is the only place the route reaches the
// secret-key client, which keeps the A10 import boundary intact.
export function productionChatDeps(): ChatDeps {
  return {
    authenticate: requireUser,
    admin: () => {
      try { return createAdminClient(); } catch { throw new ConfigError("secret-key client is not configured"); }
    },
    embedder: () => {
      const apiKey = process.env.OPENAI_API_KEY;
      if (!apiKey) throw new ConfigError("OPENAI_API_KEY is not set");
      return openAiEmbedder({ apiKey, model: process.env.OPENAI_EMBEDDING_MODEL || "text-embedding-3-small",
        timeoutMs: EMBED_TIMEOUT_MS, maxAttempts: 2 });
    },
    model: () => {
      try { return chatModelFromEnv(); } catch { throw new ConfigError("chat model is not configured"); }
    },
    verifier: () => {
      try { return verifierModelFromEnv(); } catch { throw new ConfigError("verifier model is not configured"); }
    },
    rateLimit: rateLimitConfig(),
  };
}
