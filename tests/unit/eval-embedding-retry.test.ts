import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { BudgetGuard, BudgetStopError } from "@/lib/eval/budget";
import { EVAL_EMBED_BATCH, makeEvalEmbedder } from "@/lib/eval/embedder";
import { Ledger } from "@/lib/eval/ledger";
import { APPROVED_PLAN } from "@/lib/eval/plan";
import { openAiEmbedder } from "@/lib/ingest/embed";

// Transient embedding failures must not create provider requests beyond the counted budget. The real provider client (openAiEmbedder)
// retries by default; the evaluation embedder has maxAttempts 1, and the guard counts one request per batch. `fetch` is stubbed, so
// "provider requests" are exactly the fetch calls.
let dir: string, file: string;
beforeEach(() => { dir = mkdtempSync(path.join(tmpdir(), "hp-embed-")); file = path.join(dir, "ledger.jsonl"); });
afterEach(() => { vi.unstubAllGlobals(); rmSync(dir, { recursive: true, force: true }); });

const ok = (n: number) => ({ ok: true, status: 200, json: async () => ({ data: Array.from({ length: n }, (_, index) => ({ index, embedding: [0.1] })) }) });
const stub = (...responses: unknown[]) => { let i = 0; const f = vi.fn(async () => { const r = responses[Math.min(i++, responses.length - 1)]; if (r instanceof Error) throw r; return r; }); vi.stubGlobal("fetch", f); return f; };
const emb = () => makeEvalEmbedder({ apiKey: "k", model: "text-embedding-3-small", timeoutMs: 1000 });
const prices = { chatIn: 1, chatOut: 1, verifierIn: 1, verifierOut: 1, embedIn: 1 };
const guard = (l: Ledger, phase: "baseline" | "lifecycle" = "baseline") => new BudgetGuard({ ledger: l, phase, prices, caps: { maxTokens: 1e12, maxUsd: 1e9 } });
const embeddingEntries = () => readFileSync(file, "utf8").split("\n").filter(Boolean).map((x) => JSON.parse(x)).filter((e) => e.type === "call_start" && e.kind === "embedding").length;

describe("no hidden embedding retries", () => {
  it("a transient 5xx, a 429 and a network error each produce exactly ONE provider request, then an error", async () => {
    for (const first of [{ ok: false, status: 503 }, { ok: false, status: 429 }, new Error("network down")]) {
      const f = stub(first, ok(1));                                     // a retry would have succeeded: it must not be attempted
      await expect(emb().embed(["hello"])).rejects.toThrow(/embedding request failed/);
      expect(f).toHaveBeenCalledTimes(1);
      vi.unstubAllGlobals();
    }
  });
  it("control: the default provider client DOES retry (this is what the evaluation embedder avoids)", async () => {
    const f = stub({ ok: false, status: 503 }, ok(1));
    const r = await openAiEmbedder({ apiKey: "k", model: "m", maxAttempts: 2 }).embed(["hello"]);
    expect(r).toHaveLength(1);
    expect(f).toHaveBeenCalledTimes(2);                                 // one failed request + one retry: two provider requests behind one embed() call
  }, 10_000);
  it("through the guard, provider requests equal counted requests, including failures (no uncounted request exists)", async () => {
    const l = Ledger.open(file), g = guard(l), m = g.wrapEmbedder(emb());
    const f = stub({ ok: false, status: 503 }, ok(1), { ok: false, status: 429 }, ok(1), ok(1));
    for (let i = 0; i < 5; i++) { try { await m.embed(["q"]); } catch { /* transient failures are errors */ } }
    expect(f).toHaveBeenCalledTimes(5);
    expect(g.usage.embeddingRequests).toBe(5);
    expect(embeddingEntries()).toBe(5);
    expect(l.state().mainEmbeddingRequests).toBe(5);
    l.close();
  });
  it("a call with more texts than one batch is counted as one request per batch, and each is a real provider request", async () => {
    const l = Ledger.open(file), g = guard(l), m = g.wrapEmbedder(emb());
    const f = stub(ok(EVAL_EMBED_BATCH), ok(36));
    const out = await m.embed(Array.from({ length: EVAL_EMBED_BATCH + 36 }, (_, i) => `text ${i}`));
    expect(out).toHaveLength(EVAL_EMBED_BATCH + 36);
    expect(f).toHaveBeenCalledTimes(2);
    expect(g.usage.embeddingRequests).toBe(2);
    l.close();
  });
  it("the hard cap of 236 holds: with 235 used, one more request is made, then every further request is refused BEFORE reaching the provider", async () => {
    const l = Ledger.open(file);
    for (let i = 0; i < APPROVED_PLAN.totalEmbeddingRequests - 1; i++) l.callEnd(l.callStart("baseline", "embedding", 1, 0), 1, 0, true);
    const g = guard(l), m = g.wrapEmbedder(emb());
    const f = stub({ ok: false, status: 503 }, ok(1));
    await expect(m.embed(["a"])).rejects.toThrow(/embedding request failed/);   // the 236th request fails transiently: it still counts
    expect(f).toHaveBeenCalledTimes(1);
    await expect(m.embed(["b"])).rejects.toBeInstanceOf(BudgetStopError);
    expect(f).toHaveBeenCalledTimes(1);                                          // no retry, no further provider request
    expect(l.state().mainEmbeddingRequests).toBe(APPROVED_PLAN.totalEmbeddingRequests);
    expect(g.tripped).toMatch(/embedding request limit/);
    l.close();
  }, 60_000);
  it("the 702 model-call budget and the 236 embedding budget are separate: embeddings never consume model calls", async () => {
    const l = Ledger.open(file), g = guard(l), m = g.wrapEmbedder(emb());
    stub(ok(1));
    await m.embed(["x"]);
    expect(l.state()).toMatchObject({ mainModelCalls: 0, mainEmbeddingRequests: 1 });
    expect(g.usage.remainingModelCalls).toBe(APPROVED_PLAN.totalModelCalls);
    expect(APPROVED_PLAN.totalEmbeddingRequests).toBe(236);
    l.close();
  });
  it("both evaluation entry points build their embedder through makeEvalEmbedder (maxAttempts 1), never through openAiEmbedder directly", () => {
    const root = path.resolve(__dirname, "../..");
    for (const f of ["eval/run.ts", "eval/extras.ts"]) {
      const src = readFileSync(path.join(root, f), "utf8");
      expect(src, f).toContain("makeEvalEmbedder(");
      expect(src, f).not.toMatch(/openAiEmbedder/);
    }
    expect(readFileSync(path.join(root, "lib/eval/embedder.ts"), "utf8")).toMatch(/maxAttempts: 1/);
  });
});
