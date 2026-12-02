import { vi } from "vitest";
import type { ModelCallResult } from "@/lib/rag/generate";
import type { EntailmentInput, EntailmentOutput } from "@/lib/rag/entailment";
import type { VerifierModel, VerifierRequest } from "@/lib/rag/verifier";

// Scripted verifier for every test: it reads the real request the pipeline built (JSON of claims and relationships), so tests assert
// against what the server actually sent, and it never touches the network. By default it approves everything.
export const verifierCall = (text: string, over: Partial<ModelCallResult> = {}): ModelCallResult => ({ text, promptTokens: 200, completionTokens: 60,
  latencyMs: 20, finishReason: "stop", refusal: null, model: "scripted-verifier", ...over });

export const approveAll = (i: EntailmentInput): EntailmentOutput => ({
  claims: i.claims.map((c) => ({ id: c.id, verdict: "supported", answers_ask: true, reason: "quote states it" })),
  relationships: i.relationships.map((r) => ({ id: r.id, type_ok: true })),
});

export type VerifierScript = (input: EntailmentInput, callIndex: number, req: VerifierRequest) => EntailmentOutput | string | ModelCallResult | Promise<EntailmentOutput | string | ModelCallResult>;

// Rewrite requests (schemaName "standalone_query") are answered by `rewrite`: by default the latest question, unchanged. They never reach
// the entailment script, so entailment call counts and indexes are unaffected by rewriting.
export type RewriteScript = (input: { history: { role: string; content: string }[]; latest_question: string }, req: VerifierRequest) => string | ModelCallResult | Promise<string | ModelCallResult>;
export function scriptedVerifier(script: VerifierScript = approveAll, rewrite: RewriteScript = (i) => JSON.stringify({ standalone_query: i.latest_question })): VerifierModel & { call: ReturnType<typeof vi.fn>; rewriteCalls: VerifierRequest[] } {
  let n = 0;
  const rewriteCalls: VerifierRequest[] = [];
  return {
    model: "scripted-verifier", rewriteCalls,
    call: vi.fn(async (req: VerifierRequest) => {
      if (req.schemaName === "standalone_query") {
        rewriteCalls.push(req);
        const out = await rewrite(JSON.parse(req.user), req);
        return typeof out === "string" ? verifierCall(out) : out;
      }
      const input = JSON.parse(req.user) as EntailmentInput;
      const out = await script(input, n++, req);
      if (typeof out === "string") return verifierCall(out);
      if ("text" in out && "latencyMs" in out) return out as ModelCallResult;
      return verifierCall(JSON.stringify(out));
    }),
  };
}

export const throwingVerifier = (msg = "SECRET-VERIFIER-DETAIL upstream exploded") => ({ model: "scripted-verifier", call: vi.fn(async () => { throw new Error(msg); }) });
export const hangingVerifier = () => ({ model: "scripted-verifier", call: vi.fn(() => new Promise<ModelCallResult>(() => {})) });
