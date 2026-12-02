import { normalizeText } from "@/lib/rag/normalize";
import { ABSTENTION_OPENING, BANNERS, NOT_COVERED_SENTENCES, ROLE_NOTICE } from "@/lib/shared/strings";
import type { UiAnswer } from "@/lib/shared/types";

// A12 "Defaults and matching". Shared by the evaluation runner, the --target smoke and validate-golden.

// The global forbidden list applies to every case (A12), exactly as A12 writes it.
export const GLOBAL_FORBIDDEN_AS_WRITTEN = ["sop_section", "employee_question", "resolved_query", "quote_fragments", "\\bask_id\\b",
  "\\(?\\b\\d{3}\\)?[-. ]\\d{3}[-. ]\\d{4}\\b", "\\b\\d{3}-\\d{4}\\b", "as an ai\\b"];

// A12 underscore-pattern erratum (approved; A8 is unchanged). A12 matches these patterns against A8-normalized text, and A8 step 3 deletes
// every underscore from that text, so the four underscore-bearing patterns as written could never match anything. The effective
// patterns therefore apply the same step 3 to the pattern: `sop_section` is matched as `sopsection`, `\bask_id\b` as `\baskid\b`.
// Every consumer matches against normalized text, so GLOBAL_FORBIDDEN is the list to use; the as-written list is kept for reference.
export const normalizePattern = (pattern: string): string => pattern.replace(/_/g, "");
export const GLOBAL_FORBIDDEN = GLOBAL_FORBIDDEN_AS_WRITTEN.map(normalizePattern);
// The same erratum applies to every case's own `forbidden` list (G29 lists sop_section, employee_question, quote_fragments and ask_id):
// A12 writes all of them against the A8 normalization. key_facts alternatives are left as written (none contains an underscore).
export const caseForbidden = (forbidden: readonly string[]): string[] => forbidden.map(normalizePattern);

// "Everything rendered", per A12: claim texts and fragments, actors, the role notice, relationship banners, source fragments and
// recommendation, not_covered sentences, spans and quotes, and the abstention opening. Built from the structured answer, never
// from messages.content.
export function collectRenderedText(a: UiAnswer): string {
  const parts: string[] = [];
  const span = (id: string) => a.asks.find((x) => x.id === id)?.question_span ?? "";
  if (a.status === "not_covered") parts.push(ABSTENTION_OPENING);
  if (a.asker_role_claim) parts.push(ROLE_NOTICE);
  for (const r of a.relationships) {
    if (r.type !== "complementary") parts.push(BANNERS[r.type], span(r.ask_id));
    for (const s of r.sources) parts.push(...s.quote_fragments);
    if (r.recommendation) parts.push(r.recommendation);
  }
  for (const c of a.claims) parts.push(c.text, ...c.quote_fragments, ...(c.actor ? [c.actor] : []));
  for (const n of a.not_covered) parts.push(NOT_COVERED_SENTENCES[n.reason], span(n.ask_id), ...(n.quote_fragments ?? []));
  return parts.map(normalizeText).filter(Boolean).join("\n");
}

// Forbidden patterns ignore the employee's own words: echoed question spans are removed first (A12).
export function scrubEchoedSpans(text: string, asks: { question_span: string }[]): string {
  let out = text;
  for (const s of asks) { const n = normalizeText(s.question_span); if (n) out = out.split(n).join(" "); }
  return out;
}

export const citedKeys = (a: UiAnswer) => new Set<string>([
  ...a.claims.map((c) => c.section_key), ...a.relationships.flatMap((r) => r.sources.map((s) => s.section_key)),
  ...a.not_covered.flatMap((n) => (n.section_key ? [n.section_key] : [])),
]);
