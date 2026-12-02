import type { SupabaseClient } from "@supabase/supabase-js";
import type { Embedder } from "@/lib/ingest/embed";
import type { Xref } from "@/lib/ingest/parse";
import { K_FTS, K_OUT, K_VEC, MAX_DIRECT_CONTEXT, MAX_EXPANDED_CONTEXT, XREF_TOP_RESULTS, retrievalConfig, type RetrievalConfig } from "./config";
import type { Eligibility } from "./applicability";
import type { ContextSection, GateResult, HybridRow, RetrievalResult } from "./types";

// A6 steps 2 to 6 and the tier 2 corpus context (step 7). Rewrite (step 1) lives in lib/rag/rewrite.ts; the tier 2 decision in the pipeline.

// Upper bound on the extra candidates requested per list for a property scope (a guard, far above any real corpus here).
const MAX_SCOPE_OVERFETCH = 200;

export interface HybridParams {
  queryText: string;
  embedding: number[];
  kVec?: number;
  kFts?: number;
  kOut?: number;
  docKeys?: string[] | null;
}

// Calls public.hybrid_search as the given client's role (user-scoped client in the app, so RLS applies).
// The embedding goes over REST as a JSON array (1.1-C3). Fusion (RRF, k = 60) happens inside the function.
export async function runHybridSearch(supabase: SupabaseClient, p: HybridParams): Promise<HybridRow[]> {
  const { data, error } = await supabase.rpc("hybrid_search", {
    query_text: p.queryText,
    query_embedding: p.embedding,
    k_vec: p.kVec ?? K_VEC,
    k_fts: p.kFts ?? K_FTS,
    k_out: p.kOut ?? K_OUT,
    doc_keys: p.docKeys ?? null,
  });
  if (error) throw new Error(`hybrid_search failed: ${error.message}`);
  return ((data ?? []) as HybridRow[]).map((r) => ({
    ...r,
    vec_rank: r.vec_rank ?? null,
    fts_rank: r.fts_rank ?? null,
    cosine: r.cosine ?? null,
    lex_cov: r.lex_cov ?? 0,
  }));
}

// A6 step 4: low confidence when top cosine < RETRIEVAL_MIN_SIM AND max lex_cov <= RETRIEVAL_ABSTAIN_MAX_LEXCOV.
// Both conditions are required: strong lexical coverage keeps the gate open even when cosine is weak,
// and a strong cosine keeps it open even with no keyword overlap. No results at all is low confidence.
export function confidenceGate(rows: HybridRow[], cfg: RetrievalConfig = retrievalConfig()): GateResult {
  const cosines = rows.map((r) => r.cosine).filter((c): c is number => typeof c === "number");
  const topCosine = cosines.length ? Math.max(...cosines) : null;
  const maxLexCov = rows.length ? Math.max(...rows.map((r) => r.lex_cov)) : 0;
  const cosineLow = topCosine === null || topCosine < cfg.minSim;
  return {
    lowConfidence: cosineLow && maxLexCov <= cfg.abstainMaxLexCov,
    topCosine, maxLexCov, minSim: cfg.minSim, abstainMaxLexCov: cfg.abstainMaxLexCov,
  };
}

export interface FetchedSection {
  id: string; section_key: string; part: number; numbering: string | null; heading: string | null;
  heading_path: string[]; content_md: string; template_ids: string[]; xrefs: Xref[];
  doc_key: string; doc_title: string; doc_owner: string | null; last_reviewed: string | null; doc_version: number;
}

// Reads section text through the caller's client, so RLS decides what is visible. A row that disappears
// between search and fetch (deactivated by an ingestion, hidden by RLS) is simply absent from the map.
export async function fetchSections(supabase: SupabaseClient, ids: string[]): Promise<Map<string, FetchedSection>> {
  const out = new Map<string, FetchedSection>();
  if (!ids.length) return out;
  const { data, error } = await supabase.from("sop_sections")
    .select("id, section_key, part, numbering, heading, heading_path, content_md, template_ids, xrefs, " +
            "sop_documents!inner(doc_key, title, owner, last_reviewed, version)")
    .in("id", ids);
  if (error) throw new Error(`reading sop_sections failed: ${error.message}`);
  for (const raw of (data ?? []) as unknown as (Omit<FetchedSection, "doc_key" | "doc_title" | "doc_owner" |
      "last_reviewed" | "doc_version"> & { sop_documents: { doc_key: string; title: string; owner: string | null;
      last_reviewed: string | null; version: number } })[]) {
    const { sop_documents: d, ...s } = raw;
    out.set(s.id, { ...s, heading_path: s.heading_path ?? [], template_ids: s.template_ids ?? [],
      xrefs: s.xrefs ?? [], doc_key: d.doc_key, doc_title: d.title, doc_owner: d.owner,
      last_reviewed: d.last_reviewed, doc_version: d.version });
  }
  return out;
}

export function toContextSection(handle: string, f: FetchedSection, retrieval: ContextSection["retrieval"], viaXref: boolean): ContextSection {
  return {
    handle, section_id: f.id, section_key: f.section_key, part: f.part, doc_key: f.doc_key,
    doc_title: f.doc_title, doc_owner: f.doc_owner, last_reviewed: f.last_reviewed, doc_version: f.doc_version,
    numbering: f.numbering, heading: f.heading, heading_path: f.heading_path, content_md: f.content_md,
    template_ids: f.template_ids, xrefs: f.xrefs, via_xref: viaXref, retrieval,
  };
}

// A6 step 6: opaque handles S1..Sn in hybrid_search order; at most 12 direct sections (6 expanded slots are M2).
// The handle -> row map stays server-side. Rows with no fetched text, and repeated section ids, are skipped.
export function assembleContext(rows: HybridRow[], fetched: Map<string, FetchedSection>,
  max: number = MAX_DIRECT_CONTEXT): { sections: ContextSection[]; handleMap: Map<string, ContextSection> } {
  const sections: ContextSection[] = [];
  const handleMap = new Map<string, ContextSection>();
  const used = new Set<string>();
  for (const r of rows) {
    if (sections.length >= max) break;
    const f = fetched.get(r.section_id);
    if (!f || used.has(r.section_id)) continue;
    used.add(r.section_id);
    const handle = `S${sections.length + 1}`;
    const s = toContextSection(handle, f, { rrf: r.rrf, vec_rank: r.vec_rank, fts_rank: r.fts_rank, cosine: r.cosine, lex_cov: r.lex_cov }, false);
    sections.push(s);
    handleMap.set(handle, s);
  }
  return { sections, handleMap };
}

export interface RetrieveOptions {
  supabase: SupabaseClient;   // user-scoped in the app
  embedder: Embedder;
  query: string;              // standalone query (the raw question when there is no rewrite)
  docKeys?: string[] | null;
  config?: RetrievalConfig;
  expand?: boolean;           // A6 step 5: cross-reference expansion. Off for retrieval-eval, which measures direct retrieval only.
  // Property scope: when set, only sections this accepts can enter the context (direct hits, cross-reference additions, tier 2 corpus).
  // Absent = all properties: no filtering, and the code path below is the original one.
  eligible?: Eligibility;
  // Property scope: how many sections of the active corpus are ineligible. The vector and full-text candidate lists are lengthened by this much,
  // so after the ineligible sections are removed at least K_VEC / K_FTS eligible candidates remain in each list, exactly as the unscoped search
  // would have produced over the eligible corpus. Unknown = 0 (the original list lengths).
  ineligibleCount?: number;
}

// A6 step 5. For the top 5 results, resolve each cross-reference, depth 1, at most 6 added sections, ordered after the direct hits.
//  - a section-level reference adds that section and its children;
//  - document-level references are resolved with ONE hybrid_search call with doc_keys set to all referenced documents, keeping the
//    best section per document.
// Sections already in the context are never added twice. Handles continue after the direct ones; every added section has via_xref true.
export async function expandCrossReferences(p: {
  supabase: SupabaseClient; direct: ContextSection[]; embedding: number[]; queryText: string; maxAdded?: number; eligible?: Eligibility;
}): Promise<ContextSection[]> {
  const maxAdded = p.maxAdded ?? MAX_EXPANDED_CONTEXT;
  const have = new Set(p.direct.map((s) => s.section_id));
  type Target = { kind: "section"; doc_key: string; key: string } | { kind: "doc"; doc_key: string };
  const targets: Target[] = [];
  const seen = new Set<string>();
  for (const s of p.direct.slice(0, XREF_TOP_RESULTS)) {
    for (const x of s.xrefs) {
      const t: Target = x.section ? { kind: "section", doc_key: x.doc_key, key: `${x.doc_key}#${x.section}` } : { kind: "doc", doc_key: x.doc_key };
      const id = t.kind === "section" ? t.key : `doc:${t.doc_key}`;
      if (!seen.has(id)) { seen.add(id); targets.push(t); }
    }
  }
  if (!targets.length) return [];

  // section-level: the section itself and its children (rows whose parent_key is the section), active only (RLS also applies)
  const secKeys = targets.flatMap((t) => (t.kind === "section" ? [t.key] : []));
  const byKey = new Map<string, { id: string; ordinal: number }[]>();
  if (secKeys.length) {
    const cols = "id, section_key, parent_key, ordinal, part";
    const [own, kids] = await Promise.all([
      p.supabase.from("sop_sections").select(cols).eq("is_active", true).in("section_key", secKeys),
      p.supabase.from("sop_sections").select(cols).eq("is_active", true).in("parent_key", secKeys),
    ]);
    if (own.error || kids.error) throw new Error("reading cross-referenced sections failed");
    type R = { id: string; section_key: string; parent_key: string | null; ordinal: number; part: number };
    for (const r of [...((own.data ?? []) as R[]), ...((kids.data ?? []) as R[])]) {
      if (r.section_key.endsWith("#0")) continue;
      const owner = secKeys.includes(r.section_key) ? r.section_key : r.parent_key!;
      const list = byKey.get(owner) ?? [];
      if (!list.some((x) => x.id === r.id)) list.push({ id: r.id, ordinal: r.ordinal * 100 + r.part + (r.section_key === owner ? -1_000_000 : 0) });
      byKey.set(owner, list);
    }
  }

  // document-level: one call, best section per referenced document
  const docKeys = [...new Set(targets.flatMap((t) => (t.kind === "doc" ? [t.doc_key] : [])))];
  const bestByDoc = new Map<string, HybridRow>();
  let docRows: HybridRow[] = [];
  if (docKeys.length) docRows = await runHybridSearch(p.supabase, { queryText: p.queryText, embedding: p.embedding, docKeys });
  // Property scope: classify every candidate (section-level targets, their children and the document-level hits) BEFORE they compete for
  // the six slots, so a section of another property can neither be added nor use up a slot.
  const pre = p.eligible
    ? await fetchSections(p.supabase, [...new Set([...[...byKey.values()].flatMap((l) => l.map((x) => x.id)), ...docRows.map((r) => r.section_id)])])
    : null;
  const allowed = (id: string) => { if (!pre) return true; const f = pre.get(id); return !!f && p.eligible!(f); };
  for (const r of docRows) if (!have.has(r.section_id) && allowed(r.section_id) && !bestByDoc.has(r.doc_key)) bestByDoc.set(r.doc_key, r);

  const order: { id: string; retrieval: ContextSection["retrieval"] }[] = [];
  const queued = new Set<string>();
  const queue = (id: string, retrieval: ContextSection["retrieval"]) => {
    if (have.has(id) || queued.has(id) || order.length >= maxAdded || !allowed(id)) return;
    queued.add(id); order.push({ id, retrieval });
  };
  const none: ContextSection["retrieval"] = { rrf: 0, vec_rank: null, fts_rank: null, cosine: null, lex_cov: 0 };
  for (const t of targets) {
    if (t.kind === "section") for (const r of (byKey.get(t.key) ?? []).sort((a, b) => a.ordinal - b.ordinal)) queue(r.id, none);
    else { const r = bestByDoc.get(t.doc_key); if (r) queue(r.section_id, { rrf: r.rrf, vec_rank: r.vec_rank, fts_rank: r.fts_rank, cosine: r.cosine, lex_cov: r.lex_cov }); }
  }
  if (!order.length) return [];
  const fetched = pre ?? await fetchSections(p.supabase, order.map((o) => o.id));
  const added: ContextSection[] = [];
  for (const o of order) {
    const f = fetched.get(o.id);
    if (!f) continue;
    added.push(toContextSection(`S${p.direct.length + added.length + 1}`, f, o.retrieval, true));
  }
  return added;
}

// A6 step 7: the full active corpus ordered by document and section, with handles. '#0' preambles are left out (they hold document
// metadata, which reaches the model through each section's attributes, exactly as for hybrid_search). `tokens` sums the stored
// token_count so the caller can compare it with TIER2_MAX_TOKENS.
export async function fetchCorpusContext(supabase: SupabaseClient, eligible?: Eligibility): Promise<{ sections: ContextSection[]; handleMap: Map<string, ContextSection>; tokens: number }> {
  const { data, error } = await supabase.from("sop_sections")
    .select("id, section_key, part, numbering, heading, heading_path, content_md, template_ids, xrefs, token_count, ordinal, " +
            "sop_documents!inner(doc_key, title, owner, last_reviewed, version, status)")
    .eq("is_active", true);
  if (error) throw new Error("reading the corpus failed");
  type Row = Omit<FetchedSection, "doc_key" | "doc_title" | "doc_owner" | "last_reviewed" | "doc_version"> & { token_count: number | null; ordinal: number;
    sop_documents: { doc_key: string; title: string; owner: string | null; last_reviewed: string | null; version: number; status: string } };
  const rows = ((data ?? []) as unknown as Row[]).filter((r) => !r.section_key.endsWith("#0") && r.sop_documents.status === "active"
      && (!eligible || eligible({ heading: r.heading, heading_path: r.heading_path ?? [] })))
    .sort((a, b) => a.sop_documents.doc_key.localeCompare(b.sop_documents.doc_key) || a.ordinal - b.ordinal || a.part - b.part);
  const sections: ContextSection[] = [];
  const handleMap = new Map<string, ContextSection>();
  let tokens = 0;
  for (const raw of rows) {
    const { sop_documents: d, token_count, ordinal: _o, ...f } = raw;
    void _o;
    tokens += token_count ?? 0;
    const sec = toContextSection(`S${sections.length + 1}`, { ...f, heading_path: f.heading_path ?? [], template_ids: f.template_ids ?? [], xrefs: f.xrefs ?? [],
      doc_key: d.doc_key, doc_title: d.title, doc_owner: d.owner, last_reviewed: d.last_reviewed, doc_version: d.version },
      { rrf: 0, vec_rank: null, fts_rank: null, cosine: null, lex_cov: 0 }, false);
    sections.push(sec); handleMap.set(sec.handle, sec);
  }
  return { sections, handleMap, tokens };
}

// Embed, hybrid search, confidence gate, then (only if confident) fetch text and assemble handles.
export async function retrieve(opts: RetrieveOptions): Promise<RetrievalResult> {
  const query = opts.query.trim();
  if (!query) throw new Error("retrieve: empty query");
  const [embedding] = await opts.embedder.embed([query]);
  if (!embedding || !embedding.length) throw new Error("retrieve: embedder returned no vector");
  let rows: HybridRow[], fetched: Map<string, FetchedSection> | null = null, excludedByScope = 0;
  if (opts.eligible) {
    // Property scope. hybrid_search cannot filter by property (no schema change), so ask it for every fused candidate, classify them from
    // their stored headings, keep the eligible ones in their original RRF order, and cut to the usual K_OUT. The confidence gate then sees
    // only eligible rows: content that exists only for another property must not keep the gate open.
    const extra = Math.max(0, Math.min(Math.floor(opts.ineligibleCount ?? 0), MAX_SCOPE_OVERFETCH));
    const all = await runHybridSearch(opts.supabase, { queryText: query, embedding, docKeys: opts.docKeys, kVec: K_VEC + extra, kFts: K_FTS + extra, kOut: K_VEC + K_FTS + 2 * extra });
    fetched = await fetchSections(opts.supabase, all.map((r) => r.section_id));
    const ok = all.filter((r) => { const f = fetched!.get(r.section_id); return !!f && opts.eligible!(f); });
    excludedByScope = all.length - ok.length;
    rows = ok.slice(0, K_OUT);
  } else {
    rows = await runHybridSearch(opts.supabase, { queryText: query, embedding, docKeys: opts.docKeys });
  }
  const gate = confidenceGate(rows, opts.config ?? retrievalConfig());
  if (gate.lowConfidence) {
    return { query, embedding, rows, gate, lowConfidence: true, sections: [], handleMap: new Map(), expanded: [], expansionFailed: false, ...(opts.eligible ? { excludedByScope } : {}) };
  }
  fetched = fetched ?? await fetchSections(opts.supabase, rows.map((r) => r.section_id));
  const { sections, handleMap } = assembleContext(rows, fetched);
  let expanded: ContextSection[] = [], expansionFailed = false;
  if (opts.expand) {
    // Expansion enriches a context that already exists: if it fails the answer is still built from the direct hits, and the
    // failure is logged (an answer from direct hits is never a wrong abstention).
    try { expanded = await expandCrossReferences({ supabase: opts.supabase, direct: sections, embedding, queryText: query, eligible: opts.eligible }); }
    catch { expansionFailed = true; }
    for (const e of expanded) { sections.push(e); handleMap.set(e.handle, e); }
  }
  return { query, embedding, rows, gate, lowConfidence: false, sections, handleMap, expanded, expansionFailed, ...(opts.eligible ? { excludedByScope } : {}) };
}
