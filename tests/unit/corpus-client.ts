import { vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { allSections } from "./rag-fixtures";

// A small in-memory stand-in for the user-scoped client over the REAL parsed corpus: it applies .eq and .in filters (which the generic
// chain fake in chat-fixtures ignores), so cross-reference expansion is tested against real section keys, parents and xrefs.
export const idOf = (key: string, part = 1) => `id-${key}-${part}`;
const rows = () => allSections.map(({ doc, s }) => ({
  id: idOf(s.section_key, s.part), section_key: s.section_key, part: s.part, parent_key: s.parent_key, ordinal: s.ordinal, numbering: s.numbering, heading: s.heading,
  heading_path: s.heading_path, content_md: s.content_md, template_ids: s.template_ids, xrefs: s.xrefs, embed_text: s.embed_text, token_count: s.token_count, is_active: true,
  sop_documents: { doc_key: doc.doc_key, title: doc.title, owner: doc.owner, last_reviewed: doc.last_reviewed, version: 1, status: "active" },
}));

export interface CorpusClientOpts {
  directKeys?: string[];                         // rows returned by a hybrid_search call without doc_keys
  cosine?: number; lexCov?: number;
  failDocKeySearch?: boolean;                    // make the document-level hybrid_search call fail
  reverse?: boolean;                             // return sop_sections rows in reverse order (the database promises no order)
}
export function makeCorpusClient(o: CorpusClientOpts = {}) {
  const all = rows();
  const hit = (key: string, i: number, cosine: number | null) => {
    const r = all.find((x) => x.section_key === key)!;
    return { section_id: r.id, section_key: key, doc_key: key.split("#")[0], document_id: "d", rrf: 1 / (60 + i + 1), vec_rank: i + 1, fts_rank: i + 1, cosine, lex_cov: o.lexCov ?? 0.8 };
  };
  const rpc = vi.fn(async (name: string, args: { doc_keys?: string[] | null }) => {
    if (name !== "hybrid_search") return { data: null, error: { message: "unexpected rpc" } };
    if (args.doc_keys) {
      if (o.failDocKeySearch) return { data: null, error: { message: "boom" } };
      // best first: the document's sections in document order, three per document
      const out = args.doc_keys.flatMap((d) => all.filter((r) => r.sop_documents.doc_key === d && !r.section_key.endsWith("#0")).slice(0, 3).map((r, i) => hit(r.section_key, i, o.cosine ?? 0.5)));
      return { data: out, error: null };
    }
    return { data: (o.directKeys ?? ["SOP01#3"]).map((k, i) => hit(k, i, o.cosine ?? 0.5)), error: null };
  });
  const from = vi.fn((table: string) => {
    const source: Record<string, unknown>[] = table === "sop_sections" ? (o.reverse ? [...all].reverse() : all) : table === "sop_documents"
      ? [...new Set(all.map((r) => r.sop_documents.doc_key))].map((k) => ({ doc_key: k, version: 1, status: "active" })) : [];
    const filters: ((r: Record<string, unknown>) => boolean)[] = [];
    const b: Record<string, unknown> = {};
    b.select = () => b;
    b.eq = (c: string, v: unknown) => { filters.push((r) => r[c] === v); return b; };
    b.in = (c: string, vs: unknown[]) => { filters.push((r) => vs.includes(r[c])); return b; };
    b.order = () => b; b.limit = () => b;
    b.then = (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) => Promise.resolve({ data: source.filter((r) => filters.every((f) => f(r))), error: null }).then(res, rej);
    return b;
  });
  return { rpc, from, client: { rpc, from } as unknown as SupabaseClient };
}
