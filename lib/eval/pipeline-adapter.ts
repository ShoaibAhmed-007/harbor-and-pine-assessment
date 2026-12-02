import type { PipelineOutcome } from "@/lib/rag/pipeline";
import type { UiAnswer } from "@/lib/shared/types";
import type { CaseOutcome } from "./types";

// Maps the pipeline's outcome to what the evaluation needs. Pure, so it is tested with scripted outcomes.
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

export function toCaseOutcome(o: PipelineOutcome, latencyMs: number): CaseOutcome {
  const tokens = (k: "prompt_tokens" | "completion_tokens") => o.llmCalls.reduce((n, c) => n + (c[k] ?? 0), 0);
  // retrieval metadata lives on the answer row, or on the embedding row for a low-confidence abstention
  const meta = o.llmCalls.map((c) => c.retrieval).find((r): r is Record<string, unknown> => isObj(r) && Array.isArray(r.results)) ?? null;
  const results = (Array.isArray(meta?.results) ? meta!.results : []).filter(isObj);
  const gate = isObj(meta?.gate) ? (meta!.gate as Record<string, unknown>) : null;
  const base = { retrievedKeys: results.map((r) => String(r.section_key)).slice(0, 12), topCosine: num(gate?.top_cosine), maxLexCov: num(gate?.max_lex_cov),
    latencyMs, promptTokens: tokens("prompt_tokens"), completionTokens: tokens("completion_tokens"),
    tier2Reason: typeof meta?.tier2_reason === "string" ? meta.tier2_reason : null };
  if (o.kind === "error") {
    return { ...base, kind: "error", answer: null, errorCode: `${o.stage}:${o.code}`, gateFired: null, keptClaims: 0, droppedClaims: 0, claimsAllVerified: null };
  }
  const answer = o.answer as UiAnswer;
  const verified = answer.claims.every((c) => { const v = (c as unknown as { verification?: Record<string, boolean | null> }).verification;
    return !v || (v.d1 === true && v.d2 === true && v.d3 === true && v.d5 === true && v.d4 !== false); });
  return { ...base, kind: "answer", answer, errorCode: null, gateFired: o.lowConfidence, keptClaims: answer.claims.length,
    droppedClaims: o.dropped.filter((d) => d.item === "claim").length, claimsAllVerified: verified };
}
