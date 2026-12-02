import type { HybridRow } from "./types";

// Pure metric helpers for scripts/retrieval-eval (A6 "Retrieval validation"). No I/O.

export interface GoldenCase {
  id: string; category: string; question: string; expected_status: string[]; key_facts: string[][];
  forbidden: string[]; expected_sections: string[]; acceptable_sections: string[];
  expect_relationship: unknown; expect_actor: string[]; holdout: boolean; setup: string | null;
}

export const docKeyOf = (sectionKey: string) => sectionKey.split("#")[0];

// Answerable: the golden case accepts answered or partial. Abstention positive: exactly ['not_covered'] (A12).
export const isAnswerable = (c: GoldenCase) => c.expected_status.some((s) => s === "answered" || s === "partial");
export const isAbstentionPositive = (c: GoldenCase) => c.expected_status.length === 1 && c.expected_status[0] === "not_covered";

export interface Recall { found: number; total: number }

// Share of expected section keys present in the first n ranked keys.
export function recallAt(rankedKeys: string[], expected: string[], n: number): Recall {
  const top = new Set(rankedKeys.slice(0, n));
  return { found: expected.filter((k) => top.has(k)).length, total: expected.length };
}

// Share of the first n results whose document appears among the expected sections' documents.
export function docPrecisionAt(rankedKeys: string[], expected: string[], n: number): Recall {
  const docs = new Set(expected.map(docKeyOf));
  const top = rankedKeys.slice(0, n);
  return { found: top.filter((k) => docs.has(docKeyOf(k))).length, total: top.length };
}

// Keyword arm, OR form: rows the OR tsquery matched, in fts order. Call hybrid_search with k_fts 20 and a
// wide k_out; fts_rank is non-null exactly for the keyword arm's top 20.
export function keywordOrKeys(rows: HybridRow[], n = 20): string[] {
  return rows.filter((r) => r.fts_rank !== null).sort((a, b) => a.fts_rank! - b.fts_rank!).slice(0, n)
    .map((r) => r.section_key);
}

// Keyword arm, AND form (recorded only). A section matches the AND query exactly when it contains every
// distinct query lexeme, i.e. lex_cov = 1. Call with k_fts wide enough to cover the corpus. The AND form's own
// ts_rank_cd ordering is not exposed by hybrid_search, so order falls back to the OR ranking; `overflow`
// flags when more than n sections matched (ordering then approximates the AND ranking).
export function keywordAndKeys(rows: HybridRow[], n = 20): { keys: string[]; overflow: boolean } {
  const all = rows.filter((r) => r.fts_rank !== null && r.lex_cov >= 1 - 1e-9)
    .sort((a, b) => a.fts_rank! - b.fts_rank!);
  return { keys: all.slice(0, n).map((r) => r.section_key), overflow: all.length > n };
}

export function pooled(rs: Recall[]): number | null {
  const total = rs.reduce((a, r) => a + r.total, 0);
  return total ? rs.reduce((a, r) => a + r.found, 0) / total : null;
}
export function macro(rs: Recall[]): number | null {
  const valid = rs.filter((r) => r.total > 0);
  return valid.length ? valid.reduce((a, r) => a + r.found / r.total, 0) / valid.length : null;
}
