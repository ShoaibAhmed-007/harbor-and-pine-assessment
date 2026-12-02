import { normalizeText } from "./normalize";
import { maskCompanyName as clean, propertiesMentioned, type PropertyScope } from "./scope";

// Property applicability of a SOP section, derived from the section's own structure and nothing else (no section ids, no property
// hard-coding: property names come from the corpus, see buildPropertyScope).
//
// What the corpus supports. A section is exclusive to a property only when a HEADING in its path names that property (a section titled
// for one property, such as a per-property subsection). A property named inside body text is not exclusivity: SOPs routinely state a
// general rule and a property-specific clause in the same section (an exception, a table row, a parenthetical), and dropping such a
// section would hide the general rule. So:
//   specific      a heading names exactly one property          -> eligible for that property only
//   multi         a heading names several properties            -> eligible for each property it names
//   explicit_all  a heading says it covers all/every property   -> eligible for every property
//   unstated      no heading scopes it                          -> eligible for every property (the safe default: nothing is hidden)
// `unstated` sections whose body names properties are flagged `mixed` (reported, still eligible); the claim-level scope check (D6) is what
// keeps another property's clause from reaching an answer for the selected property.
export type ApplicabilityKind = "specific" | "multi" | "explicit_all" | "unstated";
export interface Applicability { kind: ApplicabilityKind; properties: string[]; basis: string | null; mixed: boolean; bodyProperties: string[] }

export interface HeadingText { heading: string | null; heading_path: string[] }
export interface SectionText extends HeadingText { content_md: string }

const EXPLICIT_ALL = /\b(?:all|every|each)\s+(?:of\s+(?:the|our)\s+)?propert(?:y|ies)\b/;

function headingProperties(heading: string, scope: PropertyScope): string[] {
  return [...propertiesMentioned(clean(heading).replace(/\([^)]*\)/g, " "), scope)].sort();
}

// Eligibility depends on headings only (never on body text), so it can be computed from heading columns alone.
export function classifyHeadings(s: HeadingText, scope: PropertyScope): Pick<Applicability, "kind" | "properties" | "basis"> {
  // heading_path[0] is the document title; the section's own heading is the last element (or `heading` when the path is shorter).
  const chain = [...s.heading_path.slice(1), ...(s.heading && !s.heading_path.includes(s.heading) ? [s.heading] : [])];
  for (let i = chain.length - 1; i >= 0; i--) {                       // the deepest heading that scopes the section wins
    const names = headingProperties(chain[i], scope);
    if (names.length) return { kind: names.length === 1 ? "specific" : "multi", properties: names, basis: chain[i] };
    if (EXPLICIT_ALL.test(normalizeText(chain[i]))) return { kind: "explicit_all", properties: [], basis: chain[i] };
  }
  return { kind: "unstated", properties: [], basis: null };
}

export function classifySection(s: SectionText, scope: PropertyScope): Applicability {
  const h = classifyHeadings(s, scope);
  // every mention counts here, including exceptions and parentheticals: this flag only reports, it never changes eligibility
  const bodyProperties = h.kind === "unstated" ? [...propertiesMentioned(clean(s.content_md), scope)].sort() : [];
  return { ...h, mixed: h.kind === "unstated" && bodyProperties.length > 0, bodyProperties };
}

// `property` is the selected property's normalized corpus name. A section scoped to properties that do not include it is excluded.
// If the selected name is unknown to the corpus (it changed), every scoped section is excluded: fail closed, never open.
export function isEligible(a: Pick<Applicability, "kind" | "properties">, property: string): boolean {
  if (a.kind === "unstated" || a.kind === "explicit_all") return true;
  return a.properties.includes(property);
}

export type Eligibility = (s: HeadingText) => boolean;
export function makeEligibility(propertyName: string, scope: PropertyScope): Eligibility {
  const property = normalizeText(propertyName);
  return (s) => isEligible(classifyHeadings(s, scope), property);
}

export { clean as maskCompanyName };
