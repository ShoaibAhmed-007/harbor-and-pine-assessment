import { createHash } from "node:crypto";

export interface Embedder {
  model: string;
  embed(texts: string[]): Promise<number[][]>;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// OpenAI embeddings with batching, retry and exponential backoff (A5 step 4).
export function openAiEmbedder(opts: { apiKey: string; model: string; batchSize?: number; timeoutMs?: number; maxAttempts?: number }): Embedder {
  const batchSize = opts.batchSize ?? 64;
  return {
    model: opts.model,
    async embed(texts) {
      const out: number[][] = [];
      for (let i = 0; i < texts.length; i += batchSize) {
        const batch = texts.slice(i, i + batchSize);
        for (let attempt = 0; ; attempt++) {
          const res = await fetch(`${process.env.OPENAI_BASE_URL ?? "https://api.openai.com/v1"}/embeddings`, {   // OPENAI_BASE_URL: local verification stacks only
            method: "POST",
            headers: { "Content-Type": "application/json", Authorization: `Bearer ${opts.apiKey}` },
            body: JSON.stringify({ model: opts.model, input: batch }),
            signal: AbortSignal.timeout(opts.timeoutMs ?? 8000 * 4),
          }).catch((e: unknown) => ({ ok: false, status: 0, error: e }) as const);
          if ("json" in res && res.ok) {
            const body = (await res.json()) as { data: { index: number; embedding: number[] }[] };
            body.data.sort((a, b) => a.index - b.index).forEach((d) => out.push(d.embedding));
            break;
          }
          const status = "status" in res ? res.status : 0;
          if (attempt >= (opts.maxAttempts ?? 5) - 1 || (status >= 400 && status < 500 && status !== 429)) {
            throw new Error(`embedding request failed (status ${status})`);
          }
          await sleep(500 * 2 ** attempt);
        }
      }
      return out;
    },
  };
}

// Deterministic fake for tests and local stacks without OpenAI. Refused in production by the caller.
export function fakeEmbedder(dims = 1536): Embedder {
  return {
    model: "fake-deterministic",
    async embed(texts) {
      return texts.map((t) => {
        const v: number[] = [];
        let seed = createHash("sha256").update(t).digest();
        while (v.length < dims) {
          for (const byte of seed) if (v.length < dims) v.push(byte / 255 - 0.5);
          seed = createHash("sha256").update(seed).digest();
        }
        const norm = Math.hypot(...v);
        return v.map((x) => x / norm);
      });
    },
  };
}
