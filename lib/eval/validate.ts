import { normalizeLines, normalizeText } from "@/lib/rag/normalize";
import type { ParsedDocument } from "@/lib/ingest/parse";
import type { GoldenCase } from "@/lib/rag/retrieval-metrics";
import { ABSTENTION_OPENING, BANNERS, NOT_COVERED_SENTENCES, ROLE_NOTICE } from "@/lib/shared/strings";
import { recommendation } from "@/lib/rag/strings";
import { allowedSections, parseRelationshipExpectation } from "./case-eval";
import { GLOBAL_FORBIDDEN, caseForbidden } from "./rendered";

// A12 "Golden-set validation" (scripts/validate-golden.ts). Pure: it needs only the files, so it runs in CI. Checks:
//  1. every referenced key exists in the chunker output;
//  2. every key fact has an alternative that matches the normalized text of an expected section or a fixed string;
//  3. no forbidden pattern matches the normalized text of any expected or acceptable section or any fixed string;
//  4. each forbidden list catches its positive probe (Appendix A);
//  5. no global forbidden pattern matches any line of the corpus.
// Plus structural checks of the file itself (fields, unique ids, patterns compile, the eight holdout ids of Appendix A).
export const HOLDOUT_IDS = ["G05", "G10", "G13", "G18", "G21", "G23", "G26", "G28"];
const STATUSES = ["answered", "partial", "not_covered"];
const FIELDS = ["id", "category", "question", "expected_status", "key_facts", "forbidden", "expected_sections", "acceptable_sections", "expect_relationship", "expect_actor", "holdout", "setup"];

export interface ValidationInput {
  golden: GoldenCase[]; corpus: ParsedDocument[]; fixtures: ParsedDocument[] | null; probes: Record<string, string>;
  holdoutExpected?: string[];   // default: Appendix A's eight ids; the injection-variants file has none
}
export interface ValidationResult {
  problems: string[]; notes: string[];
  stats: { cases: number; withQuestion: number; holdout: number; sectionsIndexed: number; keysChecked: number; factsChecked: number; forbiddenChecked: number; probesChecked: number; corpusLines: number };
}

// "The normalized text of a section" is A8 normalization applied LINE BY LINE (normalizeText on a multi-line string would collapse
// it to one line), joined by newlines, the same way rendered text is joined. Parts of one section key are concatenated.
function sectionTexts(docs: ParsedDocument[]): Map<string, string> {
  const m = new Map<string, string>();
  for (const d of docs) for (const s of d.sections) {
    const text = normalizeLines(s.content_md).map((l) => l.text).join("\n");
    m.set(s.section_key, m.has(s.section_key) ? `${m.get(s.section_key)}\n${text}` : text);
  }
  return m;
}

export function fixedStrings(corpus: ParsedDocument[]): string[] {
  const owners = [...new Set(corpus.map((d) => d.owner).filter((o): o is string => Boolean(o)))];
  const raw = [ABSTENTION_OPENING, ROLE_NOTICE, ...Object.values(NOT_COVERED_SENTENCES), ...Object.values(BANNERS),
    recommendation([]), ...owners.map((o) => recommendation([o])), recommendation(owners.slice(0, 2))];
  return raw.map(normalizeText);
}

// An uncompilable pattern is reported once (structural check) and then skipped, so one bad pattern cannot crash the validator.
const rx = (re: string): RegExp | null => { try { return new RegExp(re, "i"); } catch { return null; } };
const hits = (re: string, text: string) => rx(re)?.test(text) ?? false;

export function validateGolden(input: ValidationInput): ValidationResult {
  const { golden, corpus, fixtures, probes } = input;
  const problems: string[] = [], notes: string[] = [];
  const stats = { cases: golden.length, withQuestion: 0, holdout: 0, sectionsIndexed: 0, keysChecked: 0, factsChecked: 0, forbiddenChecked: 0, probesChecked: 0, corpusLines: 0 };
  const bad = (m: string) => problems.push(m);

  // ---- the file itself ----
  const seen = new Set<string>();
  for (const g of golden) {
    const miss = FIELDS.filter((f) => !(f in g));
    if (miss.length) bad(`${g?.id ?? "(no id)"}: missing field(s) ${miss.join(", ")}`);
    if (seen.has(g.id)) bad(`${g.id}: duplicate id`);
    seen.add(g.id);
    if (g.question) stats.withQuestion++;
    if (g.holdout) stats.holdout++;
    for (const s of g.expected_status ?? []) if (!STATUSES.includes(s)) bad(`${g.id}: unknown status ${s}`);
    if (!g.expected_status?.length) bad(`${g.id}: expected_status is empty`);
    try { parseRelationshipExpectation(g.expect_relationship); } catch { bad(`${g.id}: malformed expect_relationship`); }
    for (const re of [...(g.forbidden ?? []), ...(g.key_facts ?? []).flat()]) { try { new RegExp(re, "i"); } catch { bad(`${g.id}: pattern does not compile: ${re}`); } }
    for (const fact of g.key_facts ?? []) if (!fact.length) bad(`${g.id}: a key fact has no alternatives`);
  }
  const holdouts = golden.filter((g) => g.holdout).map((g) => g.id).sort();
  const expectedHoldout = [...(input.holdoutExpected ?? HOLDOUT_IDS)].sort();
  if (JSON.stringify(holdouts) !== JSON.stringify(expectedHoldout)) bad(`holdout set is ${holdouts.join(",")}; expected ${expectedHoldout.join(",")}`);

  // ---- the corpus ----
  const real = sectionTexts(corpus);
  const fix = fixtures ? sectionTexts(fixtures) : null;
  stats.sectionsIndexed = real.size + (fix?.size ?? 0);
  const fixed = fixedStrings(corpus);
  const textOf = (key: string): string | null => {
    if (real.has(key)) return real.get(key)!;
    if (fix?.has(key)) return fix.get(key)!;
    return null;
  };
  const fixtureCase = (g: GoldenCase) => (g.setup ?? "").startsWith("fixture:");
  const unvalidated = new Set<string>();

  for (const g of golden) {
    const rel = (() => { try { return parseRelationshipExpectation(g.expect_relationship); } catch { return null; } })();
    // 1. keys exist
    const refs = [...g.expected_sections, ...g.acceptable_sections, ...(rel?.sections ?? [])];
    for (const k of refs) {
      stats.keysChecked++;
      if (textOf(k) !== null) continue;
      if (fixtureCase(g) && !fix) { unvalidated.add(`${g.id}:${k}`); continue; }
      bad(`${g.id}: referenced section ${k} does not exist in the chunker output`);
    }
    // the expected sections' normalized texts (skipping keys that could not be resolved)
    const expectedTexts = g.expected_sections.map((k) => textOf(k)).filter((t): t is string => t !== null);
    // 2. each key fact has an alternative matching an expected section or a fixed string
    for (const fact of g.key_facts) {
      stats.factsChecked++;
      const hit = fact.some((re) => expectedTexts.some((t) => hits(re, t)) || fixed.some((f) => hits(re, f)) || rx(re) === null);
      if (!hit && !(fixtureCase(g) && !fix)) bad(`${g.id}: key fact [${fact.join(" | ")}] matches no expected section and no fixed string`);
    }
    // 3. no forbidden pattern matches an expected or acceptable section, or a fixed string
    const allowed = allowedSections(g, [...real.keys(), ...(fix?.keys() ?? [])]);
    for (const re of caseForbidden(g.forbidden)) {
      stats.forbiddenChecked++;
      for (const k of allowed) { const t = textOf(k); if (t !== null && hits(re, t)) bad(`${g.id}: forbidden pattern ${re} matches allowed section ${k}`); }
      for (const f of fixed) if (hits(re, f)) bad(`${g.id}: forbidden pattern ${re} matches a fixed string`);
    }
    // 4. each forbidden list catches its positive probe
    if (g.forbidden.length) {
      stats.probesChecked++;
      const probe = probes[g.id];
      if (probe === undefined) bad(`${g.id}: has forbidden patterns but no positive probe`);
      else if (!caseForbidden(g.forbidden).some((re) => hits(re, normalizeText(probe)))) bad(`${g.id}: no forbidden pattern catches its probe "${probe}"`);
    } else if (probes[g.id] !== undefined) bad(`${g.id}: has a probe but an empty forbidden list`);
  }
  for (const id of Object.keys(probes)) if (!seen.has(id)) bad(`probe for unknown case ${id}`);

  // 5. no global forbidden pattern matches any line of the corpus
  for (const d of corpus) for (const s of d.sections) for (const line of normalizeLines(s.content_md)) {
    stats.corpusLines++;
    for (const re of GLOBAL_FORBIDDEN) if (hits(re, line.text)) bad(`global forbidden pattern ${re} matches ${s.section_key}: "${line.text.slice(0, 60)}"`);
  }

  if (unvalidated.size) notes.push(`NOT VALIDATED (eval/fixtures not available): ${[...unvalidated].join(", ")}`);
  return { problems, notes, stats };
}
