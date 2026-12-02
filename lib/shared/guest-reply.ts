import { classifyHeadings } from "@/lib/rag/applicability";
import { normalizeText } from "@/lib/rag/normalize";
import { propertiesMentioned, scopeFromNames } from "@/lib/rag/scope";
import { propertyDependentLine } from "@/lib/rag/segments";
import { PROPERTIES, propertyById } from "./properties";
import type { UiAnswer, UiClaim } from "./types";

// B1: an optional guest reply DRAFT built only from the already verified answer. No model is called and nothing is rewritten or added: the body is the
// verified claim texts, verbatim, between a greeting and a sign-off made of placeholders. A draft is never produced when it could mislead.
//   none/not_covered   the SOPs do not cover it: nothing to send.
//   none/conflict      sources conflict or are ambiguous: the UI says so; no definitive wording is offered.
//   none/template      the answer already carries the SOP's own message template (shown as a template card).
//   none/no_guest_facing   every verified statement is an instruction to staff (roles, logging, approvals, imperatives).
//   none/needs_review  every guest-facing statement is specific to a property, mixes properties, or could not be checked (see below).
// Authority (approval) claims are never worded as a promise: the draft carries an explicit "needs approval" placeholder. Parts of the question the
// SOPs did not cover appear as explicit "[Not covered ...]" placeholders. Statements for staff are left out and counted.
//
// Property safety. A guest at one property must never receive another property's rule, and a draft for "All properties" goes to a guest of unknown
// property. A claim is kept only when it is demonstrably safe:
//   - scoped answer (stored `property_scope` = P): the claim and its quotes name no property other than P, and the cited section's own heading does not
//     scope it to properties that exclude P;
//   - All properties: the claim and its quotes name no property at all, the cited section's heading is not property-specific or multi-property, and the
//     cited line carries no value that depends on the property (an exception clause, a per-group value, a "does not offer" row).
// A claim that fails any test, or whose source could not be checked, is OMITTED (never edited) and counted, and the draft says staff must review the source.
export type GuestReply =
  | { kind: "none"; reason: "not_covered" | "conflict" | "template" | "no_guest_facing" | "needs_review" }
  | { kind: "draft"; text: string; notes: string[]; scopeLabel: string | null; omittedForStaff: number; omittedForProperty: number };

// What is known about a cited section (from /api/sources for the answer's stored property). A claim whose section is missing here cannot be checked.
export interface SectionContext { heading_path: string[]; content_md: string | null }
export interface DraftContext { sections: Record<string, SectionContext | undefined> }

const INTERNAL = /\b(VAs?|Daily Tracker|Access Sheet|contact sheet|Repairs sheet|Deposit Log|team chat|on-call|internal|Guest Experience Lead|Operations Manager|Maintenance Coordinator|Housekeeping Supervisor|Finance|owner|cleaners?|spot checker|approv\w*|escalat\w*|log(?:ged|s)?|reservation notes|booking calendar)\b/i;
const STAFF_IMPERATIVE = /^\s*(never|always|do not|don't|send|ask|check|call|message|log|add|use|tell|open|create|reply|record|update|wait|confirm|offer|charge|assign|screenshot)\b/i;

export const GREETING = "Hi {guest first name},";
export const FALLBACK_LINE = "{Add anything specific to this guest here}";
export const SIGN_OFF = "Best regards,\n{your name}";

const CANON = scopeFromNames(PROPERTIES.filter((p) => p.id !== "all").map((p) => normalizeText(p.name)));

// Table rows are about their first cell (the subject). A quote names other properties legitimately when it states an exception ("except Bellview, where ..."),
// so for a scoped answer (already verified claim by claim against its property) only the claim's own text and the SUBJECT of a quoted row must be free of
// other properties; for All properties every quote must be free of any property name.
const subjectOf = (fragment: string) => (fragment.trim().startsWith("|") ? fragment.trim().slice(1).split("|")[0] ?? "" : "");
function propertySafe(c: UiClaim, selected: string | null, ctx: DraftContext | undefined): boolean {
  const names = (t: string) => propertiesMentioned(t, CANON);
  const mentioned = selected ? new Set([...names(c.text), ...c.quote_fragments.flatMap((f) => [...names(subjectOf(f))])])
    : new Set([...names(c.text), ...c.quote_fragments.flatMap((f) => [...names(f)])]);
  if (selected ? [...mentioned].some((n) => n !== selected) : mentioned.size > 0) return false;
  if (!ctx) return true;                                                   // callers without section data (legacy/unit use) get the name checks only
  const sec = ctx.sections[c.section_id];
  if (!sec) return false;                                                  // the cited section could not be checked
  const h = classifyHeadings({ heading: null, heading_path: sec.heading_path }, CANON);
  if ((h.kind === "specific" || h.kind === "multi") && (!selected || !h.properties.includes(selected))) return false;
  if (!selected) {
    if (sec.content_md === null) return false;
    if (propertyDependentLine(sec.content_md, c.quote_fragments, CANON)) return false;
  }
  return true;
}

export function buildGuestReply(answer: UiAnswer, ctx?: DraftContext): GuestReply {
  if (answer.status === "not_covered") return { kind: "none", reason: "not_covered" };
  if (answer.relationships.some((r) => r.type !== "complementary")) return { kind: "none", reason: "conflict" };
  if (answer.claims.some((c) => c.kind === "template")) return { kind: "none", reason: "template" };

  const guestFacing = answer.claims.filter((c) => (c.kind === "fact" || c.kind === "procedure" || c.kind === "exception")
    && !INTERNAL.test(c.text) && !STAFF_IMPERATIVE.test(c.text));
  if (!guestFacing.length) return { kind: "none", reason: "no_guest_facing" };

  const selected = answer.property_scope ? (propertyById(answer.property_scope) ? normalizeText(propertyById(answer.property_scope)!.name) : null) : null;
  const safe = guestFacing.filter((c) => propertySafe(c, selected, ctx));
  const omittedForProperty = guestFacing.length - safe.length;
  if (!safe.length) return { kind: "none", reason: "needs_review" };

  const lines = safe.map((c) => c.text.trim());
  const notes: string[] = [];
  const span = (askId: string) => answer.asks.find((a) => a.id === askId)?.question_span.trim() ?? "";

  const actors = [...new Set(answer.claims.filter((c) => c.kind === "authority" && c.actor).map((c) => c.actor!.trim()))];
  for (const a of actors) {
    lines.push(`[Needs approval from ${a} before you confirm this to the guest.]`);
    notes.push(`The SOP requires approval from ${a}. Do not promise anything until you have it.`);
  }
  for (const n of answer.not_covered) {
    const s = span(n.ask_id);
    lines.push(`[Not covered by the SOPs${s ? `: "${s}"` : ""}. Confirm before replying.]`);
  }
  if (answer.not_covered.length) notes.push("Part of the question is not covered by the SOPs. The draft marks it; fill it in only from a confirmed source.");
  if (omittedForProperty > 0) {
    notes.push(`${omittedForProperty} verified SOP ${omittedForProperty === 1 ? "statement is" : "statements are"} specific to a property, mix several properties or could not be checked, so ${omittedForProperty === 1 ? "it was" : "they were"} left out. Staff must review the source before sending.`);
  }
  const omitted = answer.claims.length - guestFacing.length - answer.claims.filter((c) => c.kind === "authority").length;
  if (omitted > 0) notes.push(`${omitted} verified SOP ${omitted === 1 ? "statement is" : "statements are"} instructions for staff and ${omitted === 1 ? "was" : "were"} left out.`);

  const text = [GREETING, "", ...lines, "", FALLBACK_LINE, "", SIGN_OFF].join("\n");
  return { kind: "draft", text, notes, scopeLabel: answer.property_scope ? propertyById(answer.property_scope)?.name ?? null : null, omittedForStaff: Math.max(0, omitted), omittedForProperty };
}
