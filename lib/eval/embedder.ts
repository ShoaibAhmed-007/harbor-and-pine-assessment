import { openAiEmbedder, type Embedder } from "@/lib/ingest/embed";

// The evaluation's embedding client: NO hidden retries. openAiEmbedder retries up to 5 times with backoff by default, and each retry is a
// real provider request that the budget guard (one count per embed() call) would not see. With maxAttempts 1 a transient failure is an error,
// never an extra request. The batch size is fixed here and the guard counts one request per batch (BudgetGuard.wrapEmbedder).
export const EVAL_EMBED_BATCH = 64;
export function makeEvalEmbedder(o: { apiKey: string; model: string; timeoutMs: number }): Embedder {
  return openAiEmbedder({ apiKey: o.apiKey, model: o.model, timeoutMs: o.timeoutMs, maxAttempts: 1, batchSize: EVAL_EMBED_BATCH });
}
