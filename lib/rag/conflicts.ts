import { normalizeLines, normalizeText } from "./normalize";
import type { ContextSection } from "./types";
import type { VerifiedAnswer } from "./schema";
import { quantityByDimension } from "./quantities";
import { scopedMentions, type PropertyScope } from "./scope";

// Conflict probe. The answering model is told to report a relationship when sections disagree, but it can state one side and never look at
// the other (a verified claim names an actor while another retrieved section names a DIFFERENT actor for the same decision). This module
// finds such pairs deterministically so the pipeline can ask the model, once, to look again. It never decides anything: it does not choose
// a side, invents no precedence and creates no relationship itself. Only a relationship the model reports and the verifier accepts is shown.
//
// A candidate needs all of: a verified claim that names an actor; a line in ANOTHER retrieved section that names a different actor; and
// enough shared content words (>= 60% of the claim's, at least one) to be about the same decision. Different actors alone, or shared words
// alone, never make a candidate.

export interface ConflictCandidate {
  kind: "actor" | "quantity";
  claimId: string; askId: string; claimHandle: string; otherHandle: string; otherKey: string;
  line: string; claimActors: string[]; lineActors: string[]; shared: string[];
  otherClaimId?: string; claimQuote?: string; dimension?: string;     // quantity candidates
}

const STOP = new Set(("a an and are as at be been but by can could did do does for from had has have if in into is it its may might must no not nor of on only or "
  + "our shall should so than that the their then there these they this those to was we were what when where which while who whom whose will with would you your "
  + "any all each every own own's other another per first within about more less over under up").split(" "));
const ROLE_SUFFIX = "lead|manager|coordinator|supervisor|checker";
const ROLE_PHRASE = new RegExp(`\\b((?:[A-Z][A-Za-z]*(?: (?:&|and))?(?: [A-Z][A-Za-z]*){0,3} )?(?:${ROLE_SUFFIX.replace(/\|/g, "|").replace(/(\w+)/g, (w) => w[0].toUpperCase() + w.slice(1))}))\\b`, "g");
const LOWER_ROLE = /\b(on-call manager|owner|VAs?)\b/g;
const META_LINE = /owner of this sop/i;

const stem = (w: string) => w.replace(/(ing|ed|es|s)$/, "").replace(/(.{3,})e$/, "$1");
export function rolesIn(text: string): string[] {
  const found = new Set<string>();
  for (const m of text.matchAll(ROLE_PHRASE)) found.add(normalizeText(m[1]));
  for (const m of text.matchAll(LOWER_ROLE)) found.add(normalizeText(m[1]).replace(/^vas$/, "va"));
  return [...found];
}
export function contentStems(text: string, drop: string[]): Set<string> {
  let t = normalizeText(text);
  for (const d of drop) t = t.replace(new RegExp(`(?<![a-z0-9])${d.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![a-z0-9])`, "g"), " ");
  const out = new Set<string>();
  for (const w of t.split(/[^a-z0-9']+/)) if (w.length > 2 && !STOP.has(w) && !/^\d/.test(w)) out.add(stem(w));
  return out;
}

export function findConflictCandidates(answer: VerifiedAnswer, context: Map<string, ContextSection>, limit = 4, scope?: PropertyScope): ConflictCandidate[] {
  const out: ConflictCandidate[] = [];
  const linked = (askId: string, a: string, b: string) => answer.relationships.some((r) => r.ask_id === askId
    && r.sources.some((s) => s.section_id === a) && r.sources.some((s) => s.section_id === b));
  const sections = [...context.values()];
  const cache = new Map<string, ReturnType<typeof normalizeLines>>();
  const linesOf = (s: ContextSection) => cache.get(s.section_id) ?? (cache.set(s.section_id, normalizeLines(s.content_md)).get(s.section_id)!);

  for (const c of answer.claims) {
    const claimActors = new Set<string>([...(c.actor ? [normalizeText(c.actor)] : []), ...rolesIn(c.text), ...rolesIn(c.quote_fragments.join(" "))]);
    claimActors.delete("va"); if (c.actor && normalizeText(c.actor) === "va") claimActors.add("va");
    if (!claimActors.size) continue;
    const claimStems = contentStems(c.text, [...claimActors]);
    if (!claimStems.size) continue;
    let perClaim = 0;
    for (const sec of sections) {
      if (sec.section_id === c.section_id || linked(c.ask_id, c.section_id, sec.section_id)) continue;
      for (const line of linesOf(sec)) {
        if (line.type === "heading" || META_LINE.test(line.raw)) continue;
        const lineActors = rolesIn(line.raw);
        if (!lineActors.length || lineActors.every((a) => claimActors.has(a))) continue;
        const shared = [...claimStems].filter((w) => contentStems(line.raw, lineActors).has(w));
        if (!shared.length || shared.length / claimStems.size < 0.6) continue;
        out.push({ kind: "actor", claimId: c.id, askId: c.ask_id, claimHandle: c.handle, otherHandle: sec.handle, otherKey: sec.section_key,
          line: line.raw.replace(/\s+/g, " ").replace(/[*_`]/g, "").trim(), claimActors: [...claimActors], lineActors, shared });
        perClaim++; break;                                           // one line per section
      }
      if (perClaim >= 2 || out.length >= limit) break;
    }
    if (out.length >= limit) break;
  }
  // Quantity conflicts between two verified claims of the same ask from different sections (see quantityConflict for the narrow rule).
  for (let i = 0; i < answer.claims.length && out.length < limit; i++) {
    for (let j = i + 1; j < answer.claims.length && out.length < limit; j++) {
      const a = answer.claims[i], b = answer.claims[j];
      if (a.ask_id !== b.ask_id || a.section_id === b.section_id || linked(a.ask_id, a.section_id, b.section_id)) continue;
      const dim = quantityConflict(`${a.text} ${a.quote_fragments.join(" ")}`, `${b.text} ${b.quote_fragments.join(" ")}`, scope);
      if (!dim) continue;
      out.push({ kind: "quantity", claimId: a.id, askId: a.ask_id, claimHandle: a.handle, otherHandle: b.handle, otherKey: b.section_key, otherClaimId: b.id,
        line: b.quote_fragments.join(" ").replace(/[*_`]/g, "").replace(/\s+/g, " ").trim(), claimQuote: a.quote_fragments.join(" ").replace(/[*_`]/g, "").replace(/\s+/g, " ").trim(),
        claimActors: [], lineActors: [], shared: [], dimension: dim });
    }
  }
  return out;
}

// ---- numerical conflicts ----
// Two statements conflict numerically only when ALL of these hold (deliberately narrow: different numbers alone never qualify):
//  - both state a quantity of the SAME dimension (time, money, percent, mass, distance) and no value is the same once converted to a base
//    unit ("24 hours" equals "1 day"; "4 hours" differs from "3 days");
//  - they share at least two content words that are not units (the same event: "deposit", "released") and at least 40% of the shorter side's;
//  - neither states a sequence ("then", "after", "before", "first", "once", "until", ...), which would explain different values as stages;
//  - neither is about a named property (a property-specific value is not comparable with another statement's value).
const UNIT_STEMS = new Set(["hour", "day", "minute", "week", "month", "night", "percent", "dollar", "money", "mile", "lb", "pound"]);
const SEQUENCE = /\b(then|after|afterwards|before|first|once|followed|until|later|next|step|finally|while)\b/i;
function eventStems(text: string): Set<string> { const s = contentStems(text, []); UNIT_STEMS.forEach((u) => s.delete(u)); return s; }
export function quantityConflict(a: string, b: string, scope?: PropertyScope): string | null {
  if (SEQUENCE.test(a) || SEQUENCE.test(b)) return null;
  if (scope && (scopedMentions(a, scope).size || scopedMentions(b, scope).size)) return null;
  const qa = quantityByDimension(a), qb = quantityByDimension(b);
  const dim = [...qa.keys()].find((d) => qb.has(d) && ![...qa.get(d)!].some((v) => qb.get(d)!.has(v)));
  if (!dim) return null;
  const sa = eventStems(a), sb = eventStems(b);
  const shared = [...sa].filter((w) => sb.has(w));
  if (shared.length < 2 || shared.length < 0.4 * Math.min(sa.size, sb.size)) return null;
  return dim;
}

// Feedback lines for the regeneration block (data for the model, never shown). They quote the other section verbatim and ask the model to
// look again; they do not say which side is right.
export function conflictFeedback(candidates: ConflictCandidate[]): string[] {
  return candidates.map((k) => k.kind === "quantity" ? (`possible conflict between claim ${k.claimId} (section ${k.claimHandle}: "${(k.claimQuote ?? "").slice(0, 200)}") and claim ${k.otherClaimId} `
    + `(section ${k.otherHandle}: "${k.line.slice(0, 200)}"): they give different ${k.dimension} values for what looks like the same event. If neither quote says how they fit `
    + `together (a stage, a different case or property), report an ambiguity relationship quoting both and keep a claim for each side; if one quote does say so, ignore this note.`).replace(/\s+/g, " ") : (`possible conflict for claim ${k.claimId}: section ${k.otherHandle} says "${k.line.slice(0, 260)}" about the same decision, naming `
    + `${k.lineActors.join(" / ")} where claim ${k.claimId} names ${k.claimActors.join(" / ")}. If the two sections give different answers or leave it unclear which applies, `
    + `report a contradiction or ambiguity relationship quoting both sections and keep a claim for each side; if they do not conflict, ignore this note.`).replace(/\s+/g, " "));
}
