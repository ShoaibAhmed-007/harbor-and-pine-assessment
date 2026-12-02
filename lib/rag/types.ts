import type { Xref } from "@/lib/ingest/parse";

// One row of public.hybrid_search (A6 step 3).
export interface HybridRow {
  section_id: string;
  section_key: string;
  doc_key: string;
  document_id: string;
  rrf: number;
  vec_rank: number | null;
  fts_rank: number | null;
  cosine: number | null;
  lex_cov: number;
}

export interface GateResult {
  lowConfidence: boolean;
  topCosine: number | null; // null when no result carries an embedding
  maxLexCov: number;
  minSim: number;
  abstainMaxLexCov: number;
}

// A section prepared for the prompt (Task 7 renders it). `handle` is opaque and resolves server-side only.
export interface ContextSection {
  handle: string;                // S1..Sn
  section_id: string;
  section_key: string;
  part: number;
  doc_key: string;
  doc_title: string;
  doc_owner: string | null;
  last_reviewed: string | null;
  doc_version: number;
  numbering: string | null;
  heading: string | null;
  heading_path: string[];
  content_md: string;            // exact stored text; display and quoting always use this
  template_ids: string[];
  xrefs: Xref[];                 // carried through for M2 cross-reference expansion
  via_xref: boolean;             // true for a section added by cross-reference expansion (A6 step 5)
  retrieval: Pick<HybridRow, "rrf" | "vec_rank" | "fts_rank" | "cosine" | "lex_cov">;
}

export interface RetrievalResult {
  query: string;                 // standalone query (equals the raw question until M2 rewrite)
  rows: HybridRow[];             // hybrid_search output, kept for llm_calls retrieval metadata
  gate: GateResult;
  lowConfidence: boolean;        // true: abstain with ABSTENTION_OPENING, call no model
  embedding: number[];           // the query embedding, kept so cross-reference expansion needs no second embedding call
  sections: ContextSection[];    // empty when lowConfidence; direct hits first, then any expanded sections
  expanded: ContextSection[];    // the sections added by cross-reference expansion (a subset of `sections`)
  expansionFailed: boolean;      // expansion threw; the context is the direct hits only
  excludedByScope?: number;      // property scope only: candidates removed because they are exclusive to another property
  handleMap: Map<string, ContextSection>; // server-side only; never sent to the client
}
