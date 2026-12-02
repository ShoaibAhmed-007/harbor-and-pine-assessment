import type { GoldenCase } from "@/lib/rag/retrieval-metrics";
import type { UiAnswer } from "@/lib/shared/types";
import { GLOBAL_FORBIDDEN, caseForbidden, citedKeys, collectRenderedText, scrubEchoedSpans } from "./rendered";
import type { Check, RelationshipExpectation } from "./types";

// A12 "Case pass": status in expected_status; every key fact matched; no forbidden match; every expected section cited; the
// relationship rule; every expected actor present. Pure.
export function parseRelationshipExpectation(v: unknown): RelationshipExpectation | null {
  if (v === null || v === undefined) return null;
  const o = v as Partial<RelationshipExpectation>;
  if (typeof o !== "object" || !Array.isArray(o.types) || !Array.isArray(o.sections) || typeof o.allow_none !== "boolean") throw new Error("malformed expect_relationship");
  return { types: o.types, sections: o.sections, allow_none: o.allow_none };
}

// Relationship rule: when types are listed, a verified relationship of an allowed type citing the listed sections must exist,
// unless allow_none is true and no relationship of any other type was produced. With allow_none, a relationship of any other
// type (for example a contradiction banner on a complementary case) fails the case.
export function relationshipOk(exp: RelationshipExpectation, a: UiAnswer): { ok: boolean; detail: string } {
  if (!exp.types.length) return { ok: true, detail: "no relationship expected" };
  const rels = a.relationships;
  const others = rels.filter((r) => !exp.types.includes(r.type));
  const good = rels.some((r) => exp.types.includes(r.type) && exp.sections.every((k) => r.sources.some((s) => s.section_key === k)));
  const produced = rels.map((r) => r.type).join(", ") || "none";
  if (exp.allow_none) return { ok: others.length === 0, detail: `relationships produced: ${produced}` };
  return { ok: good, detail: `relationships produced: ${produced}` };
}

export function evaluateAnswer(g: GoldenCase, a: UiAnswer): { checks: Check[]; pass: boolean } {
  const checks: Check[] = [];
  checks.push({ name: `status is one of ${g.expected_status.join(" | ")}`, ok: g.expected_status.includes(a.status), detail: `got ${a.status}` });
  const text = collectRenderedText(a);
  for (const alts of g.key_facts) checks.push({ name: `key fact: ${alts.join(" | ")}`, ok: alts.some((re) => new RegExp(re, "i").test(text)) });
  const scrubbed = scrubEchoedSpans(text, a.asks);
  for (const re of [...GLOBAL_FORBIDDEN, ...caseForbidden(g.forbidden)]) checks.push({ name: `forbidden pattern absent: ${re}`, ok: !new RegExp(re, "i").test(scrubbed) });
  const cited = citedKeys(a);
  for (const k of g.expected_sections) checks.push({ name: `cites expected section ${k}`, ok: cited.has(k), detail: cited.size ? `cited: ${[...cited].join(", ")}` : "cites nothing" });
  const exp = parseRelationshipExpectation(g.expect_relationship);
  if (exp) { const r = relationshipOk(exp, a); checks.push({ name: `relationship: ${exp.types.join(" | ") || "none"}${exp.allow_none ? " (none allowed)" : ""}`, ok: r.ok, detail: r.detail }); }
  for (const actor of g.expect_actor) checks.push({ name: `verified authority actor ${actor}`, ok: a.claims.some((c) => c.kind === "authority" && c.actor === actor) });
  return { checks, pass: checks.every((c) => c.ok) };
}

// Sections a case may cite without penalty: expected + acceptable + every section of every document named in expected_sections.
export function allowedSections(g: GoldenCase, allKeys: Iterable<string>): Set<string> {
  const docs = new Set(g.expected_sections.map((k) => k.split("#")[0]));
  const out = new Set<string>([...g.expected_sections, ...g.acceptable_sections]);
  for (const k of allKeys) if (docs.has(k.split("#")[0])) out.add(k);
  return out;
}
