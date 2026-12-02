import { normalizeText } from "./normalize";

// D6: property scope. The corpus lists its properties in tables whose header cell is "Property" (the same names recur in several SOPs).
// A claim that names ONLY properties other than the ones the employee asked about is a rule for the wrong property. The scope is learned from
// the active corpus (nothing about any particular property is hard-coded here), cached with the name masks (lib/rag/masks.ts).
export interface PropertyScope { names: string[]; aliases: Record<string, string[]> }   // alias (normalized) -> canonical names (normalized) it may refer to

const ROW = /^\s*\|(.+)\|\s*$/;
const cells = (line: string) => ROW.exec(line)?.[1].split("|").map((c) => c.replace(/[*_`]/g, "").trim()) ?? null;
const isSeparator = (line: string) => /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?\s*$/.test(line);
// The company name contains the first word of a property ("Harbor & Pine Stays" / "The Harbor Loft"): it is never a property mention.
const COMPANY = /harbor\s*(?:&amp;|&|and)\s*pine(?:\s+stays)?/gi;
export const maskCompanyName = (s: string) => s.replace(COMPANY, " ");
const bounded = (phrase: string) => new RegExp(`(?<![a-z0-9])${phrase.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+")}(?![a-z0-9])`);

// Names appearing as the first cell of a data row under a "Property" header, in at least two distinct sections.
export function buildPropertyScope(sections: { section_key: string; embed_text: string }[]): PropertyScope {
  const seen = new Map<string, Set<string>>();
  for (const s of sections) {
    const lines = s.embed_text.split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      const head = cells(lines[i]);
      if (!head || normalizeText(head[0]) !== "property") continue;
      for (let j = i + 1; j < lines.length; j++) {
        if (isSeparator(lines[j])) continue;
        const row = cells(lines[j]);
        if (!row) break;
        const name = normalizeText(row[0].replace(/\(.*?\)/g, ""));
        if (name && name !== "property") (seen.get(name) ?? seen.set(name, new Set()).get(name)!).add(s.section_key);
      }
    }
  }
  const names = [...seen].filter(([, k]) => k.size >= 2).map(([n]) => n).sort();
  return scopeFromNames(names);
}

// Aliases for a known list of (normalized) property names. Used by buildPropertyScope (names learned from the corpus) and by client-safe code that only
// has the canonical list (lib/shared/properties.ts).
export function scopeFromNames(names: string[]): PropertyScope {
  const aliases: Record<string, Set<string>> = {};
  const add = (alias: string, name: string) => { if (alias.length >= 4) (aliases[alias] ??= new Set()).add(name); };
  for (const n of names) {
    const words = n.split(" ");
    const noThe = words[0] === "the" ? words.slice(1) : words;
    add(n, n); add(noThe.join(" "), n);
    // a sibling suffix ("... a", "... b") also has a shared form that names every sibling: "riverside duplex"
    if (noThe.length >= 3 && noThe[noThe.length - 1].length === 1) add(noThe.slice(0, -1).join(" "), n);
    // a trailing type word ("... cottage", "... tower") may be dropped: "oak street", "bellview tower"
    else if (noThe.length >= 3) add(noThe.slice(0, -1).join(" "), n);
  }
  // sibling groups ("riverside duplex a" / "riverside duplex b") are also written together: "riverside duplex a and b", "a/b", "a, b"
  const groups = new Map<string, string[]>();
  for (const n of names) { const w = n.split(" "); if (w.length >= 3 && w[w.length - 1].length === 1) (groups.get(w.slice(0, -1).join(" ")) ?? groups.set(w.slice(0, -1).join(" "), []).get(w.slice(0, -1).join(" "))!).push(n); }
  for (const [prefix, members] of groups) {
    if (members.length < 2) continue;
    for (const x of members) for (const y of members) {
      if (x === y) continue;
      const a1 = x.slice(prefix.length + 1), b1 = y.slice(prefix.length + 1);
      for (const sep of [" and ", "/", " / ", ", ", " or "]) { add(`${prefix} ${a1}${sep}${b1}`, x); add(`${prefix} ${a1}${sep}${b1}`, y); }
    }
  }
  // Shorthand the SOPs use. "Bellview 1207": first word + the trailing number. "Riverside": the shared first word of a sibling group means the
  // group ("each Riverside unit", "Riverside A & B", "Riverside A and B", "Riverside"); a bare group name can mean one or both units, so for
  // property checks it counts as the whole group and never as evidence that one particular unit is meant.
  for (const n of names) {
    const w = n.split(" "); const noThe = w[0] === "the" ? w.slice(1) : w;
    if (noThe.length >= 3 && /^\d+$/.test(noThe[noThe.length - 1])) add(`${noThe[0]} ${noThe[noThe.length - 1]}`, n);
  }
  for (const [prefix, members] of groups) {
    if (members.length < 2) continue;
    const short = prefix.split(" ")[0];
    if (short.length < 6 || names.some((n) => !members.includes(n) && (n.split(" ")[0] === "the" ? n.split(" ")[1] : n.split(" ")[0]) === short)) continue;
    for (const x of members) { add(short, x); add(`${short} ${x.slice(prefix.length + 1)}`, x); for (const y of members) { if (x === y) continue;
      for (const sep of [" and ", "/", " / ", ", ", " or "]) { add(`${short} ${x.slice(prefix.length + 1)}${sep}${y.slice(prefix.length + 1)}`, x); add(`${short} ${x.slice(prefix.length + 1)}${sep}${y.slice(prefix.length + 1)}`, y); } } }
  }
  // a distinctive first word that begins exactly one property ("bellview")
  const firstCount = new Map<string, number>();
  for (const n of names) { const w = (n.split(" ")[0] === "the" ? n.split(" ")[1] : n.split(" ")[0]) ?? ""; firstCount.set(w, (firstCount.get(w) ?? 0) + 1); }
  for (const n of names) { const w = (n.split(" ")[0] === "the" ? n.split(" ")[1] : n.split(" ")[0]) ?? ""; if (w.length >= 6 && firstCount.get(w) === 1) add(w, n); }
  return { names, aliases: Object.fromEntries(Object.entries(aliases).map(([a, set]) => [a, [...set]])) };
}

// Canonical property names mentioned in a text. The most specific alias wins: once "riverside duplex a" has matched, the shorter alias
// "riverside duplex" is not also counted for the same words.
export function propertiesMentioned(text: string, scope: PropertyScope): Set<string> {
  let t = normalizeText(maskCompanyName(text));
  const out = new Set<string>();
  for (const alias of Object.keys(scope.aliases).sort((x, y) => y.length - x.length || x.localeCompare(y))) {
    const re = new RegExp(bounded(alias).source, "g");
    if (!re.test(t)) continue;
    scope.aliases[alias].forEach((n) => out.add(n));
    t = t.replace(new RegExp(bounded(alias).source, "g"), " ");
  }
  return out;
}

// ---- scope conflicts -------------------------------------------------------------------------------------------------------------------
// A property name only SCOPES a claim when the claim is about that property. These do not: a name inside parentheses ("(Oak Street only)"),
// a name used as an exception ("except Oak Street", "Oak Street only"), a table cell other than the row's subject (first) cell, and a question
// that compares or enumerates properties ("compared with the other properties", "which properties ...").
const COMPARISON = new RegExp([
  "(?<![a-z])(?:other|another|different|all|every|each|any|both|which|rest of the)\\s+(?:[a-z-]+\\s+){0,2}(?:propert(?:y|ies)|units)\\b",
  "\\bcompar(?:e|ed|es|ing|ison)\\b", "\\bversus\\b", "(?<![a-z])vs\\.?(?![a-z])", "\\bdiffer(?:s|ent|ence|ences)?\\b", "\\bacross\\s+(?:the\\s+|all\\s+)?(?:propert|units)",
].join("|"));
export function isComparisonQuestion(question: string): boolean { return COMPARISON.test(normalizeText(question)); }

const EXCEPTION_BEFORE = /(?:except|excluding|unlike|besides|other than|apart from|not at|not in|outside|rather than)\s+(?:the\s+)?$/;
// Property names a text is ABOUT: parentheticals are removed, and a mention used as an exception is ignored.
export function scopedMentions(text: string, scope: PropertyScope): Set<string> {
  let t = normalizeText(maskCompanyName(text).replace(/\([^)]*\)/g, " "));
  const out = new Set<string>();
  for (const alias of Object.keys(scope.aliases).sort((x, y) => y.length - x.length || x.localeCompare(y))) {
    const re = new RegExp(bounded(alias).source, "g");
    let m: RegExpExecArray | null;
    while ((m = re.exec(t)) !== null) {
      const before = t.slice(0, m.index), after = t.slice(m.index + m[0].length);
      const exception = /^\s+only\b/.test(after) || EXCEPTION_BEFORE.test(before);
      if (!exception) scope.aliases[alias].forEach((n) => out.add(n));
      t = t.slice(0, m.index) + " ".repeat(m[0].length) + t.slice(m.index + m[0].length);
      re.lastIndex = m.index + m[0].length;
    }
  }
  return out;
}
// Strict scope for a request scoped to one property: every property reference in the ORIGINAL text, wherever it sits (an exception clause, a parenthetical, a
// table cell, a quotation), other than the selected property. Unlike scopedMentions nothing is stripped before matching. An alias that names a group containing the
// selected property ("Riverside" or "Riverside Duplex" for Riverside Duplex A) is not another property. Returns canonical (normalized) names, sorted.
export function otherPropertyReferences(text: string, scope: PropertyScope, selected: string): string[] {
  let t = normalizeText(maskCompanyName(text));
  const out = new Set<string>();
  for (const alias of Object.keys(scope.aliases).sort((x, y) => y.length - x.length || x.localeCompare(y))) {
    const re = new RegExp(bounded(alias).source, "g");
    let m: RegExpExecArray | null;
    while ((m = re.exec(t)) !== null) {
      const names = scope.aliases[alias];
      if (!names.includes(selected)) names.forEach((n) => out.add(n));
      t = t.slice(0, m.index) + " ".repeat(m[0].length) + t.slice(m.index + m[0].length);
      re.lastIndex = m.index + m[0].length;
    }
  }
  return [...out].sort();
}
// The part of a quoted fragment that says what it is about: the first cell of a table row, otherwise the whole fragment.
export function fragmentSubject(fragment: string): string {
  if (!fragment.includes("|")) return fragment;
  return fragment.split("|").map((c) => c.trim()).find(Boolean) ?? "";
}

// A scope conflict: the question names at least one property and does not compare or enumerate, the claim is about at least one property
// (its text, or the subject of its quote), and none is in common.
// `selected` is the property chosen in the interface (normalized corpus name). It IS the scope: a claim about other properties only is a
// conflict even when the question compares or enumerates properties, and whatever properties the question names.
export function propertyScopeConflict(question: string, claimText: string, fragments: string[], scope: PropertyScope, selected?: string | null): boolean {
  if (!scope.names.length) return false;
  if (!selected && isComparisonQuestion(question)) return false;
  const asked = selected ? new Set([selected]) : propertiesMentioned(question, scope);
  if (!asked.size) return false;
  const about = scopedMentions(claimText, scope);
  for (const f of fragments) scopedMentions(fragmentSubject(f), scope).forEach((n) => about.add(n));
  if (!about.size) return false;
  return ![...about].some((m) => asked.has(m));
}
