import { normalizeText, type NormLine } from "./normalize";
import { MAX_FRAGMENTS } from "./quotes";

// Table evidence must carry its table's complete header row (A8, D2). Models often quote the data row alone, which D2 rejects
// (`table_header_missing`) and which silently drops otherwise correct claims, relationship sources and not-covered pointers.
//
// completeTableHeaders repairs exactly that omission and nothing else: when a fragment is a COMPLETE data row of a table in the cited
// section, and no earlier fragment of the same quote is that table's header row, the header row copied from the SOURCE is inserted
// before it. The header is server-generated from the stored section text, so the displayed evidence is still verbatim source text, still
// line-bounded, still checked by verifyQuote afterwards. A fragment that is only PART of a row (or text that is not in the section)
// is never completed; it still fails D2 with the same code as before. If completing would exceed the fragment limit the quote is left
// unchanged (and fails D2 as before).
export function completeTableHeaders(fragments: string[], lines: NormLine[]): string[] {
  const out: string[] = [];
  const present = new Set<number>();            // tables whose header row is already an earlier fragment
  let cursor = 0;                               // line index after which the next fragment must match (document order)
  const headerOf = new Map<number, NormLine>();
  for (const l of lines) if (l.type === "table_header" && l.tableId !== null && !headerOf.has(l.tableId)) headerOf.set(l.tableId, l);

  for (const raw of fragments) {
    const n = normalizeText(raw);
    const headerHit = lines.find((l) => l.type === "table_header" && l.index >= cursor && l.text === n);
    if (headerHit) { present.add(headerHit.tableId!); out.push(raw); cursor = headerHit.index; continue; }
    const rowHit = lines.find((l) => l.type === "table_row" && l.index >= cursor && l.text === n);
    if (rowHit) {
      const header = headerOf.get(rowHit.tableId!);
      if (header && !present.has(rowHit.tableId!)) { out.push(header.raw.trim()); present.add(rowHit.tableId!); }
      out.push(raw); cursor = rowHit.index; continue;
    }
    const at = lines.find((l) => l.type !== "table_header" && l.type !== "table_row" && l.index >= cursor && l.text.includes(n));
    if (at) cursor = at.index;
    out.push(raw);
  }
  return out.length > MAX_FRAGMENTS && fragments.length <= MAX_FRAGMENTS ? fragments : out;
}
