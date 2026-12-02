import type { ContextSection } from "./types";
import type { VerifiedAnswer } from "./schema";
import { extractTemplateCard } from "./templates";
import { chipLabel } from "@/lib/shared/chip";
import { otherPropertyReferences, type PropertyScope } from "./scope";
import { ABSTENTION_OPENING, BANNERS, NOT_COVERED_SENTENCES, ROLE_NOTICE } from "./strings";

// Plain-text rendering of exactly what the answer card will show (A7 Persistence: messages.content). Only verified
// content and fixed strings appear: claim text, verified actors, source-derived template cards, verbatim quote
// fragments, verbatim spans of the employee's question, and the fixed strings of A8. Task 10 draws the same content.

export { chipLabel };

export function renderPlainText(answer: VerifiedAnswer, context: Map<string, ContextSection>, opts: { lowConfidence?: boolean; propertyScope?: PropertyScope | null; selectedProperty?: string | null } = {}): string {
  const out: string[] = [];
  const spanOf = (askId: string) => answer.asks.find((a) => a.id === askId)?.question_span ?? "";
  const sources = new Set<string>();
  const chip = (key: string) => { sources.add(chipLabel(key)); return `[${chipLabel(key)}]`; };

  if (answer.status === "not_covered") out.push(ABSTENTION_OPENING);
  if (opts.lowConfidence) return out.join("\n");           // low-confidence abstentions show the opening only
  if (answer.asker_role_claim) out.push(ROLE_NOTICE);

  for (const r of answer.relationships) {
    if (r.type === "complementary") { r.sources.forEach((s) => sources.add(chipLabel(s.section_key))); continue; }
    const lines = [BANNERS[r.type], `"${spanOf(r.ask_id)}"`];
    for (const s of r.sources) lines.push(`- ${s.quote_fragments.join(" … ")} ${chip(s.section_key)}`);
    if (r.recommendation) lines.push(r.recommendation);
    out.push(lines.join("\n"));
  }

  for (const c of answer.claims) {
    if (c.kind === "template" && c.template_id) {
      const sec = context.get(c.handle);
      const card = sec ? extractTemplateCard(sec.content_md, c.template_id) : null;
      // A card that names another property is never persisted for a property-scoped answer (stage 1 already rejects such a claim; this is defence in depth).
      const foreign = !!card && !!opts.propertyScope && !!opts.selectedProperty && otherPropertyReferences(`${card.title}\n${card.text}`, opts.propertyScope, opts.selectedProperty).length > 0;
      if (card && foreign) { out.push(`- Template ${c.template_id} is not shown for this property. ${chip(c.section_key)}`); continue; }
      if (card) { out.push(`- ${card.title}\n${card.text} ${chip(c.section_key)}`); continue; }
    }
    out.push(`- ${c.text}${c.kind === "authority" && c.actor ? ` (Approval: ${c.actor})` : ""} ${chip(c.section_key)}`);
  }

  for (const n of answer.not_covered) {
    const lines = [`${NOT_COVERED_SENTENCES[n.reason]} "${spanOf(n.ask_id)}"`];
    if (n.section_key && n.quote_fragments) lines.push(`  ${n.quote_fragments.join(" … ")} ${chip(n.section_key)}`);
    out.push(lines.join("\n"));
  }

  if (sources.size) out.push(`Sources: ${[...sources].join("; ")}`);
  return out.join("\n\n");
}
