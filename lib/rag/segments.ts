import { normalizeText } from "./normalize";
import { contentStems } from "./conflicts";
import { quantityUnits } from "./quantities";
import { maskCompanyName } from "./applicability";
import { propertiesMentioned, type PropertyScope } from "./scope";

// Value-level property scope for ONE line of a SOP section. Some lines state a value for a group of properties and another value for the
// rest ("... under the kitchen sink at all properties except Bellview, where it is in the laundry closet"; "Check-in: 4:00 PM (Bellview Tower 1207:
// 3:00 PM)"; "2.5 hours for the Harbor Loft and Bellview 1207, 3 hours for Oak Street Cottage and each Riverside unit"). Name matching alone (D6)
// cannot tell which value belongs to which property. This module reads exactly these three written patterns, nothing else, and decides whether a
// claim asserts a value that belongs only to other properties. Anything that is not one of these patterns is left alone (never guessed).
export interface ValueSpan { text: string; applies: Set<string> | null; excludes: Set<string> | null }   // applies null = no restriction

const props = (text: string, scope: PropertyScope) => propertiesMentioned(maskCompanyName(text), scope);
const baseBefore = (line: string, idx: number) => { const before = line.slice(0, idx); const i = before.lastIndexOf(": "); return (i >= 0 ? before.slice(i + 2) : before).trim(); };

// A: "<value> at all properties except <P>, where <other value>"       B: "<value> (<P>: <other value>)"       C: "**<value>** for <properties>"
const EXCEPT = /(?:at|for|in)\s+all\s+propert(?:y|ies)\s+except\s+([^,;()]+?)\s*,\s*where\s+([^).;]+)/i;
const PAREN = /\(([^():]{3,60}):\s*([^)]+)\)/;
const FOR_GROUP = /(\*\*[^*]+\*\*)\s+for\s+([^,;)]+)/g;

export function valueSpans(line: string, scope: PropertyScope): ValueSpan[] {
  const out: ValueSpan[] = [];
  const ex = EXCEPT.exec(line);
  if (ex) { const p = props(ex[1], scope); const base = baseBefore(line, ex.index);
    if (p.size && base) { out.push({ text: base, applies: null, excludes: p }, { text: ex[2], applies: p, excludes: null }); } }
  const pa = PAREN.exec(line);
  if (pa && !ex) { const p = props(pa[1], scope); const base = baseBefore(line, pa.index);
    if (p.size && base) { out.push({ text: base, applies: null, excludes: p }, { text: pa[2], applies: p, excludes: null }); } }
  for (const m of line.matchAll(FOR_GROUP)) { const p = props(m[2], scope); if (p.size) out.push({ text: m[1], applies: p, excludes: null }); }
  return out;
}

const TIME = /\b(\d{1,2}:\d{2})\s?([ap])\.?m\b/g;
// What a piece of text asserts: clock times, quantities with units, and content words.
export function signals(text: string): Set<string> {
  const t = text.replace(/\*/g, "").toLowerCase();
  const out = new Set<string>();
  for (const m of t.matchAll(TIME)) out.add(`t:${m[1]}${m[2]}`);
  for (const [unit, values] of quantityUnits(t)) for (const v of values) out.add(`q:${v} ${unit}`);
  for (const w of contentStems(t, [])) out.add(`w:${w}`);
  return out;
}

const applicable = (s: ValueSpan, selected: string) => (!s.applies || s.applies.has(selected)) && !(s.excludes && s.excludes.has(selected));
const lineOf = (contentMd: string, fragment: string) => { const nf = normalizeText(fragment); return nf ? contentMd.split("\n").find((l) => normalizeText(l).includes(nf)) ?? null : null; };

// "<P> does not offer <thing>": a table row for <thing> does not apply to <P> (SOP 02 section 4.1: bag drop at Bellview Tower 1207).
const NOT_OFFER = /([^.|]*?)\s+does\s+(?:\*\*)?not(?:\*\*)?\s+offer\s+([^.(;|]+)/i;
export function notOffered(contentMd: string, scope: PropertyScope): { properties: Set<string>; thing: string }[] {
  const out: { properties: Set<string>; thing: string }[] = [];
  for (const line of contentMd.split("\n")) { const m = NOT_OFFER.exec(line); if (!m) continue;
    const p = props(m[1], scope); const thing = normalizeText(m[2]); if (p.size && thing) out.push({ properties: p, thing }); }
  return out;
}
const firstCell = (line: string) => normalizeText((line.trim().startsWith("|") ? line.trim().slice(1).split("|")[0] : ""));

// True when a claim asserts a value that, in the cited line, belongs only to properties other than the selected one (and nothing it asserts is
// a value for the selected property). A claim that states both values is not dropped here; a line with no recognised pattern is never judged.
export function segmentScopeConflict(p: { claimText: string; fragments: string[]; contentMd: string; selected: string; scope: PropertyScope }): boolean {
  const claim = signals(p.claimText);
  const excluded = notOffered(p.contentMd, p.scope);
  for (const f of p.fragments) {
    const line = lineOf(p.contentMd, f);
    if (!line) continue;
    const cell = firstCell(line);
    if (cell && excluded.some((e) => e.properties.has(p.selected) && e.thing === cell)) return true;
    const spans = valueSpans(line, p.scope);
    if (spans.length < 2) continue;
    const sig = spans.map((s) => signals(s.text));
    const hit = spans.map((s, i) => { const others = new Set(sig.filter((_, j) => j !== i).flatMap((x) => [...x])); return [...sig[i]].some((x) => !others.has(x) && claim.has(x)); });
    const other = spans.some((s, i) => hit[i] && !applicable(s, p.selected)), own = spans.some((s, i) => hit[i] && applicable(s, p.selected));
    if (other && !own) return true;
  }
  return false;
}

// Does the cited line carry a value that depends on the property (one of the written patterns above, or a row the section says a property
// does not offer)? Used to keep such a statement out of a draft that is not written for one specific property.
export function propertyDependentLine(contentMd: string, fragments: string[], scope: PropertyScope): boolean {
  const excluded = notOffered(contentMd, scope);
  for (const f of fragments) {
    const line = lineOf(contentMd, f);
    if (!line) continue;
    if (valueSpans(line, scope).length >= 2) return true;
    const cell = firstCell(line);
    if (cell && excluded.some((e) => e.thing === cell)) return true;
  }
  return false;
}
