import { normalizeText, type LineType, type NormLine } from "./normalize";

// A8 fragment rules (part of D2), checked against the typed, normalized lines of the cited section.
export const MIN_FRAGMENT_CHARS = 3;
export const MIN_TOTAL_CHARS = 12;
export const MAX_TOTAL_CHARS = 600;
export const MAX_TOTAL_CHARS_TEMPLATE = 900;
export const MAX_FRAGMENTS = 4;

export type QuoteFailureCode =
  | "fragment_count" | "line_break" | "empty_fragment" | "fragment_too_short" | "total_too_short"
  | "total_too_long" | "not_found" | "out_of_order" | "table_row_incomplete" | "table_header_incomplete"
  | "table_header_missing";
export interface QuoteFailure { code: QuoteFailureCode; fragment: number | null; detail: string }
export interface FragmentMatch { fragment: number; line: number; sourceLine: number; type: LineType; start: number; end: number }
export type QuoteResult = { ok: true; matches: FragmentMatch[] } | { ok: false; failures: QuoteFailure[] };

// Count and length limits only (also used by D5).
export function fragmentLimits(fragments: string[], isTemplate = false): QuoteFailure[] {
  const f: QuoteFailure[] = [];
  if (fragments.length < 1 || fragments.length > MAX_FRAGMENTS) {
    f.push({ code: "fragment_count", fragment: null, detail: `${fragments.length} fragments (need 1 to ${MAX_FRAGMENTS})` });
  }
  let total = 0;
  fragments.forEach((raw, i) => {
    if (/[\r\n]/.test(raw.trim())) f.push({ code: "line_break", fragment: i, detail: "fragment crosses a line break" });
    const n = normalizeText(raw);
    if (!n) f.push({ code: "empty_fragment", fragment: i, detail: "fragment is empty after normalization" });
    else if (n.length < MIN_FRAGMENT_CHARS) f.push({ code: "fragment_too_short", fragment: i, detail: `fragment shorter than ${MIN_FRAGMENT_CHARS} characters` });
    total += n.length;
  });
  if (fragments.length && total < MIN_TOTAL_CHARS) f.push({ code: "total_too_short", fragment: null, detail: `total ${total} < ${MIN_TOTAL_CHARS} characters` });
  const max = isTemplate ? MAX_TOTAL_CHARS_TEMPLATE : MAX_TOTAL_CHARS;
  if (total > max) f.push({ code: "total_too_long", fragment: null, detail: `total ${total} > ${max} characters` });
  return f;
}

// D2. Rules, in addition to the limits above:
//  - every fragment lies within one normalized line of the section;
//  - fragments appear in document order: each matches at or after the end of the previous match;
//  - a fragment matching inside a table data row equals the complete normalized row, and an earlier fragment of the
//    same quote equals that table's complete header row;
//  - a fragment matching inside a table header equals the complete header row.
// Matching is greedy: the earliest position that satisfies every rule wins, which leaves the most room for later fragments.
export function verifyQuote(fragments: string[], lines: NormLine[], opts: { isTemplate?: boolean } = {}): QuoteResult {
  const failures = fragmentLimits(fragments, opts.isTemplate);
  if (failures.length) return { ok: false, failures };

  const matches: FragmentMatch[] = [];
  const headersMatched = new Set<number>();
  let cLine = 0, cOffset = 0;

  for (let fi = 0; fi < fragments.length; fi++) {
    const f = normalizeText(fragments[fi]);
    let found: FragmentMatch | null = null;
    for (let li = cLine; li < lines.length && !found; li++) {
      const line = lines[li];
      const from = li === cLine ? cOffset : 0;
      if (line.type === "table_header" || line.type === "table_row") {
        if (line.text !== f) continue;
        if (li === cLine && cOffset > 0) continue;                       // part of this row already consumed
        if (line.type === "table_row" && !headersMatched.has(line.tableId!)) continue;
        found = { fragment: fi, line: li, sourceLine: line.sourceLine, type: line.type, start: 0, end: line.text.length };
        if (line.type === "table_header") headersMatched.add(line.tableId!);
      } else {
        const at = line.text.indexOf(f, from);
        if (at >= 0) found = { fragment: fi, line: li, sourceLine: line.sourceLine, type: line.type, start: at, end: at + f.length };
      }
    }
    if (!found) return { ok: false, failures: [diagnose(fi, f, lines, cLine, cOffset, headersMatched)] };
    matches.push(found);
    cLine = found.line; cOffset = found.end;
  }
  return { ok: true, matches };
}

// Explain why a fragment did not match, without relaxing any rule.
function diagnose(fi: number, f: string, lines: NormLine[], cLine: number, cOffset: number, headersMatched: Set<number>): QuoteFailure {
  const fail = (code: QuoteFailureCode, detail: string): QuoteFailure => ({ code, fragment: fi, detail });
  const where = lines.filter((l) => l.text.includes(f));
  if (!where.length) return fail("not_found", "fragment does not appear in the cited section");
  if (where.some((l) => l.type === "table_row" && l.text === f && !headersMatched.has(l.tableId!))) {
    return fail("table_header_missing", "table row quoted without the table's complete header row as an earlier fragment");
  }
  if (where.every((l) => l.type === "table_row")) return fail("table_row_incomplete", "fragment is only part of a table row; quote the complete row");
  if (where.every((l) => l.type === "table_header")) return fail("table_header_incomplete", "fragment is only part of a table header; quote the complete header row");
  if (where.every((l) => l.type === "table_row" || l.type === "table_header")) return fail("table_row_incomplete", "fragment is only part of a table row or header");
  const afterCursor = where.some((l) => l.index > cLine || (l.index === cLine && l.text.indexOf(f, cOffset) >= 0));
  return afterCursor ? fail("not_found", "fragment does not appear in a valid position")
                     : fail("out_of_order", "fragment appears only before the previous fragment");
}
