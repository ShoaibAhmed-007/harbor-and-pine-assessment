import { unified } from "unified";
import remarkParse from "remark-parse";
import remarkGfm from "remark-gfm";
import type { Root, RootContent } from "mdast";

// A8 normalization, applied line by line to section content and to quote fragments.
export type LineType = "heading" | "paragraph" | "list_item" | "table_header" | "table_row" | "blockquote";
export interface NormLine {
  index: number;            // position among kept (non-empty) lines
  sourceLine: number;       // 0-based line in content_md
  type: LineType;
  tableId: number | null;   // identity of the table a header/row belongs to
  text: string;             // normalized
  raw: string;
}

const SEPARATOR_ROW = /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?\s*$/;

// Steps 1 to 7 on one string. A string that contains line breaks is collapsed to one line by step 7.
export function normalizeText(input: string): string {
  let s = input.normalize("NFKC");                                              // 1
  s = s.replace(/[‘’]/g, "'").replace(/[“”]/g, '"')                  // 2 quotes
       .replace(/[–—−]/g, "-");                                            // 2 dashes
  s = s.replace(/[*_`]/g, "");                                                  // 3
  s = s.replace(/^\s*>\s?/, "");                                                // 4
  if (SEPARATOR_ROW.test(s)) return "";                                         // 5
  s = s.replace(/\|/g, " ").replace(/&/g, " and ");                             // 6
  return s.replace(/\s+/g, " ").trim().toLowerCase();                           // 7
}

type Mark = { type: LineType; tableId: number | null };

function markLines(raw: string): Map<number, Mark> {
  const tree = unified().use(remarkParse).use(remarkGfm).parse(raw) as Root;
  const marks = new Map<number, Mark>();
  let tableCounter = 0;
  const setRange = (n: RootContent, type: LineType) => {
    if (!n.position) return;
    for (let l = n.position.start.line; l <= n.position.end.line; l++) marks.set(l - 1, { type, tableId: null });
  };
  const visit = (n: RootContent) => {
    switch (n.type) {
      case "heading": setRange(n, "heading"); return;
      case "blockquote": setRange(n, "blockquote"); return;       // overrides everything inside it
      case "list": for (const item of n.children) setRange(item as unknown as RootContent, "list_item"); return;
      case "table": {
        const id = ++tableCounter;
        n.children.forEach((row, i) => {
          const line = row.position!.start.line - 1;
          marks.set(line, { type: i === 0 ? "table_header" : "table_row", tableId: id });
        });
        return;
      }
      case "thematicBreak": if (n.position) marks.set(n.position.start.line - 1, { type: "paragraph", tableId: -1 }); return;
      default: setRange(n, "paragraph");
    }
  };
  tree.children.forEach(visit);
  return marks;
}

// Section content as typed, normalized, non-empty lines. Thematic breaks and table separator rows are dropped.
export function normalizeLines(contentMd: string): NormLine[] {
  const raw = contentMd.replace(/\r\n?/g, "\n");
  const marks = markLines(raw);
  const out: NormLine[] = [];
  raw.split("\n").forEach((line, i) => {
    const mark = marks.get(i) ?? { type: "paragraph" as LineType, tableId: null };
    if (mark.tableId === -1) return;                      // thematic break
    const text = normalizeText(line);
    if (!text) return;
    out.push({ index: out.length, sourceLine: i, type: mark.type, tableId: mark.tableId, text, raw: line });
  });
  return out;
}
