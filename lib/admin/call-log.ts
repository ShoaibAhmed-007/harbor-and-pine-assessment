import type { AdminCallRow, CallRetrieval, CallRetrievalResult } from "@/lib/shared/admin";

// Rebuilds llm_calls.retrieval from an allowlist of fields with strict types. Anything else (an unexpected key, a string that
// is not a short label, nested objects) is discarded, so even if a future code path stored question or answer text in this
// column it could not be shown on the admin page. Pure; no I/O.
const SECTION_KEY = /^[A-Za-z0-9._-]{1,40}(#[A-Za-z0-9._/-]{1,60})?$/;
const DROP_LABEL = /^[a-z_]{1,24}:[a-z0-9_]{1,24}$/;
const REASON = /^[a-z0-9_]{1,40}$/;
const STATUSES = ["answered", "partial", "not_covered"] as const;
const MAX_RESULTS = 50, MAX_DROPS = 40;

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const bool = (v: unknown): boolean | null => (typeof v === "boolean" ? v : null);

export function sanitizeRetrieval(raw: unknown): CallRetrieval | null {
  if (!isObj(raw)) return null;
  const g = isObj(raw.gate) ? raw.gate : null;
  const results: CallRetrievalResult[] = [];
  if (Array.isArray(raw.results)) {
    for (const r of raw.results.slice(0, MAX_RESULTS)) {
      if (!isObj(r) || typeof r.section_key !== "string" || !SECTION_KEY.test(r.section_key)) continue;
      results.push({ section_key: r.section_key, rrf: num(r.rrf), vec_rank: num(r.vec_rank), fts_rank: num(r.fts_rank),
        cosine: num(r.cosine), lex_cov: num(r.lex_cov), via_xref: r.via_xref === true });
    }
  }
  const drops: Record<string, number> = {};
  if (isObj(raw.drops)) {
    for (const [k, v] of Object.entries(raw.drops).slice(0, MAX_DROPS)) {
      const n = num(v);
      if (DROP_LABEL.test(k) && n !== null) drops[k] = n;
    }
  }
  return {
    gate: g ? { low_confidence: bool(g.low_confidence), top_cosine: num(g.top_cosine), max_lex_cov: num(g.max_lex_cov),
      min_sim: num(g.min_sim), abstain_max_lex_cov: num(g.abstain_max_lex_cov) } : null,
    results, tier2_reason: typeof raw.tier2_reason === "string" && REASON.test(raw.tier2_reason) ? raw.tier2_reason : null,
    drops, ask_fallback: bool(raw.ask_fallback),
    status: STATUSES.find((s) => s === raw.status) ?? null,
  };
}

const PURPOSES = ["rewrite", "answer", "entailment", "embedding"] as const;
export type CallRow = { id: string; user_id: string | null; purpose: string; tier: number | null; model: string;
  prompt_tokens: number | null; completion_tokens: number | null; latency_ms: number | null; retrieval: unknown; created_at: string };

export function toCallRow(r: CallRow): AdminCallRow | null {
  const purpose = PURPOSES.find((p) => p === r.purpose);
  if (!purpose) return null;
  return {
    id: r.id, created_at: r.created_at, user_ref: r.user_id ? r.user_id.slice(0, 8) : null, purpose, tier: num(r.tier),
    model: typeof r.model === "string" ? r.model.slice(0, 80) : "", prompt_tokens: num(r.prompt_tokens),
    completion_tokens: num(r.completion_tokens), latency_ms: num(r.latency_ms), retrieval: sanitizeRetrieval(r.retrieval),
  };
}
