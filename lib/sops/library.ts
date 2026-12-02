import type { SupabaseClient } from "@supabase/supabase-js";
import { classifySection, isEligible } from "@/lib/rag/applicability";
import { getCorpusScope } from "@/lib/rag/masks";
import { normalizeText } from "@/lib/rag/normalize";
import { scopeSection } from "@/lib/rag/sourcescope";
import { PROPERTIES, isScopedProperty, propertyById } from "@/lib/shared/properties";
import type { LibraryBadge, LibraryDoc, LibraryDocument, LibraryHit, LibraryList, LibrarySection } from "@/lib/shared/types";

// Read-only SOP Library. Everything shown is stored corpus data read through the CALLER's client (RLS applies): document metadata from
// sop_documents, text from sop_sections.content_md. Nothing is generated or paraphrased. For a selected property the same applicability and
// display rules as the source cards apply (lib/rag/applicability.ts, lib/rag/sourcescope.ts): sections exclusive to other properties are
// hidden, rows for other properties are removed line by line, and a section whose other-property content cannot be separated safely is not
// shown, with an explanation. All properties shows the stored text unchanged.
interface Row {
  id: string; section_key: string; part: number; ordinal: number; depth: number; numbering: string | null; heading: string | null; heading_path: string[] | null; content_md: string;
  sop_documents: { doc_key: string; title: string; owner: string | null; last_reviewed: string | null; version: number; status: string; metadata: Record<string, string> | null };
}
const idOfName = (normalized: string) => PROPERTIES.find((p) => p.id !== "all" && normalizeText(p.name) === normalized)?.id ?? null;

async function load(supabase: SupabaseClient): Promise<Row[]> {
  const { data, error } = await supabase.from("sop_sections")
    .select("id, section_key, part, ordinal, depth, numbering, heading, heading_path, content_md, sop_documents!inner(doc_key, title, owner, last_reviewed, version, status, metadata)")
    .eq("is_active", true);
  if (error) throw new Error("reading the SOP library failed");
  return ((data ?? []) as unknown as Row[]).filter((r) => r.sop_documents.status === "active" && !r.section_key.endsWith("#0"))
    .sort((a, b) => a.sop_documents.doc_key.localeCompare(b.sop_documents.doc_key) || a.ordinal - b.ordinal || a.part - b.part);
}

interface Built { doc: Row["sop_documents"]; section: LibrarySection }
async function build(supabase: SupabaseClient, property: string | undefined): Promise<{ built: Built[]; hiddenByDoc: Map<string, number>; docs: Map<string, Row["sop_documents"]> }> {
  const rows = await load(supabase);
  const { propertyScope: scope } = await getCorpusScope(supabase);
  const selected = isScopedProperty(property) ? propertyById(property)! : null;
  const selectedName = selected ? normalizeText(selected.name) : "";
  const built: Built[] = [], hiddenByDoc = new Map<string, number>(), docs = new Map<string, Row["sop_documents"]>();
  for (const r of rows) {
    docs.set(r.sop_documents.doc_key, r.sop_documents);
    const cls = classifySection({ heading: r.heading, heading_path: r.heading_path ?? [], content_md: r.content_md }, scope);
    if (selected && !isEligible(cls, selectedName)) { hiddenByDoc.set(r.sop_documents.doc_key, (hiddenByDoc.get(r.sop_documents.doc_key) ?? 0) + 1); continue; }
    const badge: LibraryBadge = cls.kind === "specific" ? "property_specific" : cls.kind === "multi" ? "multi_property" : cls.kind === "explicit_all" ? "all_properties" : cls.mixed ? "mixed" : "shared";
    const view = selected ? scopeSection(r.content_md, selected.name, scope) : { content_md: r.content_md, expansion: "full" as const, hidden_rows: 0 };
    built.push({ doc: r.sop_documents, section: {
      id: r.id, section_key: r.section_key, part: r.part, depth: Math.max(1, (r.heading_path ?? []).length - 1), numbering: r.numbering, heading: r.heading,
      badge, badge_properties: cls.properties.map(idOfName).filter((x): x is NonNullable<typeof x> => !!x),
      mode: view.expansion, hidden_rows: view.hidden_rows, content_md: view.expansion === "disabled" ? null : view.content_md } });
  }
  return { built, hiddenByDoc, docs };
}

const toDoc = (d: Row["sop_documents"], count: number): LibraryDoc => ({ doc_key: d.doc_key, title: d.title, owner: d.owner, last_reviewed: d.last_reviewed, version: d.version,
  applies_to: d.metadata?.["Applies to"] ?? null, section_count: count });
const plain = (s: string) => s.replace(/\*+/g, "").replace(/\s+/g, " ").trim();
function snippet(text: string, q: string): string | null {
  const t = plain(text), i = t.toLowerCase().indexOf(q);
  if (i < 0) return null;
  const from = Math.max(0, i - 60), to = Math.min(t.length, i + q.length + 120);
  return `${from > 0 ? "…" : ""}${t.slice(from, to)}${to < t.length ? "…" : ""}`;
}

export const MAX_QUERY = 100;
export async function listLibrary(supabase: SupabaseClient, opts: { property?: string; q?: string | null } = {}): Promise<LibraryList> {
  const { built, hiddenByDoc, docs } = await build(supabase, opts.property);
  const property = isScopedProperty(opts.property) ? opts.property : "all";
  const counts = new Map<string, number>(); for (const b of built) counts.set(b.doc.doc_key, (counts.get(b.doc.doc_key) ?? 0) + 1);
  const hidden = [...hiddenByDoc.values()].reduce((a, b) => a + b, 0);
  const q = (opts.q ?? "").trim().toLowerCase().slice(0, MAX_QUERY);
  if (!q) return { property, query: null, hidden_sections: hidden, hits: [], documents: [...docs.values()].filter((d) => counts.has(d.doc_key)).map((d) => toDoc(d, counts.get(d.doc_key)!)) };

  const hits: LibraryHit[] = []; const matches = new Map<string, number>(); const bump = (k: string) => matches.set(k, (matches.get(k) ?? 0) + 1);
  for (const d of docs.values()) if (counts.has(d.doc_key) && d.title.toLowerCase().includes(q)) { bump(d.doc_key); hits.push({ doc_key: d.doc_key, doc_title: d.title, section_id: null, section_key: null, heading: null, hit_in: "title", snippet: d.title }); }
  for (const { doc, section: s } of built) {
    const heading = [s.numbering, s.heading].filter(Boolean).join(" ");
    if (s.heading && s.heading.toLowerCase().includes(q)) { bump(doc.doc_key); hits.push({ doc_key: doc.doc_key, doc_title: doc.title, section_id: s.id, section_key: s.section_key, heading: s.heading, hit_in: "heading", snippet: heading || s.heading }); continue; }
    // text of a section that is not shown for this property (mode "disabled") is never searched or quoted
    const sn = s.content_md ? snippet(s.content_md, q) : null;
    if (sn) { bump(doc.doc_key); hits.push({ doc_key: doc.doc_key, doc_title: doc.title, section_id: s.id, section_key: s.section_key, heading: s.heading, hit_in: "content", snippet: sn }); }
  }
  return { property, query: q, hidden_sections: hidden, hits: hits.slice(0, 60),
    documents: [...docs.values()].filter((d) => matches.has(d.doc_key)).map((d) => ({ ...toDoc(d, counts.get(d.doc_key) ?? 0), matches: matches.get(d.doc_key)! })) };
}

export async function getLibraryDocument(supabase: SupabaseClient, docKey: string, property?: string): Promise<LibraryDocument | null> {
  const { built, hiddenByDoc, docs } = await build(supabase, property);
  const d = docs.get(docKey);
  if (!d) return null;
  const sections = built.filter((b) => b.doc.doc_key === docKey).map((b) => b.section);
  return { document: toDoc(d, sections.length), property: isScopedProperty(property) ? property : "all", hidden_sections: hiddenByDoc.get(docKey) ?? 0, sections };
}
