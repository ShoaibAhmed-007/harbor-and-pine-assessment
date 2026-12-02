import type { SupabaseClient } from "@supabase/supabase-js";
import { extractTemplateCard } from "@/lib/rag/templates";
import type { SourceInfo } from "@/lib/shared/types";
import { isScopedProperty, propertyById } from "@/lib/shared/properties";
import { getCorpusScope } from "@/lib/rag/masks";
import { classifyHeadings, isEligible } from "@/lib/rag/applicability";
import { mentionsOtherProperty, scopeSection } from "@/lib/rag/sourcescope";
import { normalizeText } from "@/lib/rag/normalize";

// Read-only source details for the source cards. User-scoped client only: RLS decides what is visible (active sections, and
// inactive sections only when the caller owns a citation to them), so another user's history cannot be probed. Ids RLS hides
// are simply absent from the result; the UI shows "unavailable" and never fills the gap.
export const MAX_SOURCE_IDS = 50;

type Row = {
  id: string; section_key: string; part: number; heading_path: string[] | null; content_md: string;
  template_ids: string[] | null; is_active: boolean;
  sop_documents: { doc_key: string; title: string; owner: string | null; last_reviewed: string | null; version: number; status: string };
};

// `property` (a canonical property id, or absent/"all" for the unchanged behaviour) selects the display view of each full section.
export async function getSources(supabase: SupabaseClient, ids: string[], property?: string): Promise<SourceInfo[]> {
  const unique = [...new Set(ids)].slice(0, MAX_SOURCE_IDS);
  if (!unique.length) return [];
  const { data, error } = await supabase.from("sop_sections")
    .select("id, section_key, part, heading_path, content_md, template_ids, is_active, sop_documents!inner(doc_key, title, owner, last_reviewed, version, status)")
    .in("id", unique);
  if (error) throw new Error("reading sources failed");
  const rows = (data ?? []) as unknown as Row[];

  // For superseded sections, find the active section that now carries the same key.
  const staleKeys = [...new Set(rows.filter((r) => !r.is_active).map((r) => r.section_key))];
  const current = new Map<string, string>();
  if (staleKeys.length) {
    const cur = await supabase.from("sop_sections").select("id, section_key, part").in("section_key", staleKeys).eq("is_active", true)
      .order("part", { ascending: true });
    if (cur.error) throw new Error("reading current sections failed");
    for (const c of (cur.data ?? []) as { id: string; section_key: string }[]) if (!current.has(c.section_key)) current.set(c.section_key, c.id);
  }

  const scoped = isScopedProperty(property) ? propertyById(property)! : null;
  const pscope = scoped ? (await getCorpusScope(supabase)).propertyScope : null;
  const byId = new Map(rows.map((r) => [r.id, r]));
  return unique.flatMap((id) => {
    const r = byId.get(id);
    if (!r) return [];
    const selectedName = scoped ? normalizeText(scoped.name) : "";
    // A section whose own heading is for other properties (for example a Bellview-only subsection) is not for this property: nothing of it is shown, templates included.
    const foreign = !!(scoped && pscope) && !isEligible(classifyHeadings({ heading: null, heading_path: r.heading_path ?? [] }, pscope!), selectedName);
    const view = scoped && pscope ? (foreign ? { content_md: "", expansion: "disabled" as const, hidden_rows: 0 } : scopeSection(r.content_md, scoped.name, pscope)) : null;
    const templates = (r.template_ids ?? []).flatMap((t) => {
      const card = extractTemplateCard(r.content_md, t);
      if (card && view && pscope && (foreign || mentionsOtherProperty(`${card.title}\n${card.text}`, selectedName, pscope))) return [];   // a template written for another property is not shown
      return card ? [{ id: card.id, title: card.title, text: card.text }] : [];
    });
    const cur = current.get(r.section_key) ?? null;
    return [{
      id: r.id, section_key: r.section_key, part: r.part, heading_path: r.heading_path ?? [], content_md: view ? view.content_md : r.content_md, is_active: r.is_active,
      doc: { doc_key: r.sop_documents.doc_key, title: r.sop_documents.title, owner: r.sop_documents.owner,
        last_reviewed: r.sop_documents.last_reviewed, version: r.sop_documents.version, status: r.sop_documents.status },
      templates,
      ...(view && scoped ? { scope: { property: scoped.id, expansion: view.expansion, hidden_rows: view.hidden_rows } } : {}),
      currency: r.is_active ? { state: "current" as const, current_section_id: r.id }
        : cur ? { state: "updated" as const, current_section_id: cur } : { state: "removed" as const, current_section_id: null },
    }];
  });
}
