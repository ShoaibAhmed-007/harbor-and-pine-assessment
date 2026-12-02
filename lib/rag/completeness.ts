import { normalizeLines, normalizeText } from "./normalize";
import { contentStems } from "./conflicts";
import { quantityUnits } from "./quantities";
import type { ContextSection } from "./types";
import type { VerifiedAnswer } from "./schema";

// Omission probe. A verified claim often quotes one sentence of a line, or one row of a table, and leaves out the part the same source
// states right next to it (the alternative to a limit, the opposite case of a table row). This module finds such neighbours deterministically so the
// pipeline can ask the model, once, whether the ask needs them. It adds no claim itself and decides nothing about relevance.
//
//  - continuation: another sentence of the SAME line (list item or paragraph) as a quoted sentence, sharing a content word with the claim and
//    stating a quantity or a limiting word (must, never, only, not allowed, may not, cannot, except, unless, required);
//  - complement: another row of the SAME table whose first cell equals the claim row's first cell except for a negation word ("fixed within 3
//    hours" / "not fixed within 3 hours").
// Neither is proposed when the answer already quotes it.

export interface OmissionCandidate { kind: "continuation" | "complement"; claimId: string; handle: string; sectionKey: string; text: string }

const MODAL = /\b(must|never|only|not allowed|may not|must not|cannot|can't|except|unless|required|no more than)\b/i;
const RESTRICTION = /\b(never|not allowed|may not|must not|cannot|can't|only)\b/i;
const NEGATION = new Set(["not", "no", "without", "non", "never", "cannot"]);
const norm = (x: string) => normalizeText(x).replace(/[.!?]+$/, "");          // a sentence and a fragment of it compare equal without its final stop
const strip = (raw: string) => raw.replace(/\*\*|__|`/g, "").replace(/^\s*(?:[-*+]|\d+[.)])\s+/, "").replace(/^\s*>\s?/, "").trim();
export function sentencesOf(raw: string): string[] {
  return strip(raw).split(/(?<=[.!?])\s+(?=[A-Z("'“])/).map((x) => x.trim()).filter(Boolean);
}
const firstCell = (raw: string) => raw.split("|").map((c) => c.replace(/[*_`]/g, "").trim()).find(Boolean) ?? "";
const rowKey = (raw: string) => [...contentStems(firstCell(raw), [])].filter((w) => !NEGATION.has(w)).sort().join(" ");

function quotedText(answer: VerifiedAnswer): Map<string, string> {            // section_id -> normalized text of every quote the answer shows
  const m = new Map<string, string>();
  const add = (id: string, frags: string[]) => m.set(id, `${m.get(id) ?? ""} ${frags.map(normalizeText).join(" ")}`);
  for (const c of answer.claims) add(c.section_id, c.quote_fragments);
  for (const r of answer.relationships) for (const s of r.sources) add(s.section_id, s.quote_fragments);
  for (const n of answer.not_covered) if (n.section_id && n.quote_fragments) add(n.section_id, n.quote_fragments);
  return m;
}

export function findOmissionCandidates(answer: VerifiedAnswer, context: Map<string, ContextSection>, limit = 3): OmissionCandidate[] {
  const out: OmissionCandidate[] = [];
  const shown = quotedText(answer);
  const bySection = new Map([...context.values()].map((s) => [s.section_id, s]));
  for (const c of answer.claims) {
    const sec = bySection.get(c.section_id);
    if (!sec || c.kind === "template") continue;
    const lines = normalizeLines(sec.content_md);
    const seen = shown.get(c.section_id) ?? "";
    const claimStems = contentStems(c.text, []);
    for (const f of c.quote_fragments) {
      const nf = normalizeText(f);
      const row = lines.find((l) => l.type === "table_row" && l.text === nf);
      if (row) {
        const key = rowKey(row.raw);
        if (key.split(" ").filter(Boolean).length < 2) continue;
        for (const other of lines) {
          if (other.type !== "table_row" || other.tableId !== row.tableId || other.index === row.index || rowKey(other.raw) !== key) continue;
          if (seen.includes(other.text)) continue;
          out.push({ kind: "complement", claimId: c.id, handle: c.handle, sectionKey: sec.section_key, text: other.raw.trim() });
        }
      } else {
        const line = lines.find((l) => (l.type === "list_item" || l.type === "paragraph") && l.text.includes(nf));
        if (!line) continue;
        for (const sentence of sentencesOf(line.raw)) {
          const ns = norm(sentence);
          if (!ns || nf.includes(ns) || ns.includes(nf) || seen.includes(ns)) continue;
          const shares = [...contentStems(sentence, [])].some((w) => claimStems.has(w));
          if (shares && (quantityUnits(sentence).size > 0 || MODAL.test(sentence))) out.push({ kind: "continuation", claimId: c.id, handle: c.handle, sectionKey: sec.section_key, text: sentence.slice(0, 260) });
        }
      }
      if (out.length >= limit) return dedupe(out, limit);
    }
  }
  return dedupe(out, limit);
}
const dedupe = (a: OmissionCandidate[], limit: number) => { const seen = new Set<string>(); return a.filter((x) => (seen.has(x.text) ? false : (seen.add(x.text), true))).slice(0, limit); };

export function omissionFeedback(cs: OmissionCandidate[]): string[] {
  return cs.map((k) => (k.kind === "continuation"
    ? `claim ${k.claimId} quotes part of a line of section ${k.handle} that continues: "${k.text}". If that continuation states a limit, alternative, amount, exception or condition that the ask needs, add a claim quoting it; otherwise ignore this note.`
    : `claim ${k.claimId} quotes a row of a table in section ${k.handle}; the same table has the row "${k.text}" for the opposite case. If the ask needs that case too, add a claim quoting that row; otherwise ignore this note.`).replace(/\s+/g, " "));
}

// Restriction sentences that follow a relationship source's quoted sentence in the same line and are about the same thing ("The VA never
// cancels on their own." after "... the Guest Experience Lead decides whether to cancel the booking."). They are appended to the source's quote
// by the server (verbatim, in line order) so that the side of a conflict is shown with its restriction.
export function restrictionContinuations(sec: ContextSection, fragments: string[]): string[] {
  const lines = normalizeLines(sec.content_md);
  const last = fragments.length ? normalizeText(fragments[fragments.length - 1]) : "";
  if (!last) return [];
  const line = lines.find((l) => (l.type === "list_item" || l.type === "paragraph") && l.text.includes(last));
  if (!line) return [];
  const stems = contentStems(fragments.join(" "), []);
  const all = normalizeText(fragments.join(" "));
  const out: string[] = [];
  let after = false;
  for (const sentence of sentencesOf(line.raw)) {
    const ns = norm(sentence);
    if (!after) { if (last.includes(ns) || ns.includes(last)) after = true; continue; }
    if (all.includes(ns)) continue;
    if (RESTRICTION.test(sentence) && [...contentStems(sentence, [])].some((w) => stems.has(w))) out.push(sentence.slice(0, 260));
  }
  return out.slice(0, 1);
}
