import type { VerifiedAnswer } from "./schema";

// One citations row per verified claim, relationship source and cited not_covered quote (A7 Persistence).
// Citations are resolved server-side from handles; these rows carry database ids, never model-typed references.
// Shape matches what public.finish_turn inserts.
export interface CitationRow {
  section_id: string; section_key: string; kind: "claim" | "relationship" | "not_covered";
  quote_fragments: string[]; verification: Record<string, unknown>; ordinal: number;
}

export function buildCitations(answer: VerifiedAnswer): CitationRow[] {
  const rows: Omit<CitationRow, "ordinal">[] = [];
  for (const c of answer.claims) {
    // The verifier's free-text reason is never stored here (citations are readable by their owner through PostgREST); it goes to the
    // private verification_reasons table. d1 to d5, the verdict and answers_ask are enums and booleans and stay.
    const { reason: _reason, ...verification } = c.verification;
    void _reason;
    rows.push({ section_id: c.section_id, section_key: c.section_key, kind: "claim", quote_fragments: c.quote_fragments,
      verification: { ...verification, claim_id: c.id } });
  }
  for (const r of answer.relationships) {
    for (const s of r.sources) {
      rows.push({ section_id: s.section_id, section_key: s.section_key, kind: "relationship", quote_fragments: s.quote_fragments,
        verification: { d1: true, d2: true, relationship_type: r.type, ask_id: r.ask_id, ...(r.type_ok !== undefined ? { type_ok: r.type_ok } : {}) } });
    }
  }
  for (const n of answer.not_covered) {
    if (n.section_id && n.section_key && n.quote_fragments) {
      rows.push({ section_id: n.section_id, section_key: n.section_key, kind: "not_covered", quote_fragments: n.quote_fragments,
        verification: { d1: true, d2: true, reason: n.reason, ask_id: n.ask_id } });
    }
  }
  return rows.map((r, i) => ({ ...r, ordinal: i + 1 }));
}
