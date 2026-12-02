import { describe, expect, it } from "vitest";
import { normalizeLines, normalizeText } from "@/lib/rag/normalize";
import { section } from "./rag-fixtures";

describe("normalizeText (A8 steps 1 to 7)", () => {
  it("applies NFKC, quote and dash straightening, markdown stripping, '&' and casefold", () => {
    expect(normalizeText("“Fees” – 1:30 PM — Q&A")).toBe('"fees" - 1:30 pm - q and a');
    expect(normalizeText("**$35** and `code` and _x_")).toBe("$35 and code and x");
    expect(normalizeText("ＡＢＣ　ｄｅｆ")).toBe("abc def");                    // NFKC: full-width letters and space
    expect(normalizeText("a b")).toBe("a b");                            // non-breaking space
    expect(normalizeText("−5")).toBe("-5");
  });
  it("removes a single leading blockquote marker and table pipes, collapses whitespace", () => {
    expect(normalizeText("> Hi there")).toBe("hi there");
    expect(normalizeText(">Hi")).toBe("hi");
    expect(normalizeText("| a  |   b |")).toBe("a b");
    expect(normalizeText("  many \t\n spaces  ")).toBe("many spaces");
  });
  it("drops table separator rows", () => {
    expect(normalizeText("|---|---|")).toBe("");
    expect(normalizeText("| :--- | ---: |")).toBe("");
  });
});

describe("normalizeLines (typed lines from the Markdown AST)", () => {
  it("types table header and data rows and drops the separator (SOP06#4)", () => {
    const lines = normalizeLines(section("SOP06#4").s.content_md);
    const header = lines.find((l) => l.text === "situation va can approve needs lead approval")!;
    expect(header.type).toBe("table_header");
    const rows = lines.filter((l) => l.type === "table_row");
    expect(rows).toHaveLength(6);
    expect(new Set(rows.map((r) => r.tableId))).toEqual(new Set([header.tableId]));
    expect(lines.some((l) => /^-+$/.test(l.text))).toBe(false);
    expect(lines.find((l) => l.text.startsWith("compensation is only considered"))!.type).toBe("paragraph");
    expect(lines.find((l) => l.text.includes("never offer a full refund"))!.type).toBe("list_item");
    expect(lines.find((l) => l.text.startsWith("thank you again for your patience"))!.type).toBe("blockquote");
  });
  it("keeps each table's identity separate", () => {
    const a = normalizeLines(["| h1 | h2 |", "|---|---|", "| a | b |", "", "text", "", "| g1 | g2 |", "|---|---|", "| c | d |"].join("\n"));
    const ids = a.filter((l) => l.tableId !== null).map((l) => l.tableId);
    expect(ids).toEqual([1, 1, 2, 2]);
  });
  it("types numbered list items and headings", () => {
    const lines = normalizeLines("## 5. Title\n\n1. first step\n2. second step\n\ntext");
    expect(lines.map((l) => l.type)).toEqual(["heading", "list_item", "list_item", "paragraph"]);
  });
  it("splits a multi-line paragraph into separate paragraph lines and normalizes CRLF", () => {
    const lines = normalizeLines("line one\r\nline two");
    expect(lines.map((l) => [l.type, l.text])).toEqual([["paragraph", "line one"], ["paragraph", "line two"]]);
  });
  it("drops empty and thematic-break lines", () => {
    expect(normalizeLines("a\n\n---\n\nb").map((l) => l.text)).toEqual(["a", "b"]);
  });
});
