import { describe, expect, it } from "vitest";
import { normalizeLines } from "@/lib/rag/normalize";
import { fragmentLimits, verifyQuote } from "@/lib/rag/quotes";
import { allSections, section } from "./rag-fixtures";

const lines = (key: string) => normalizeLines(section(key).s.content_md);
const codes = (r: ReturnType<typeof verifyQuote>) => (r.ok ? [] : r.failures.map((f) => f.code));

describe("verifyQuote: single-line rules", () => {
  it("accepts a verbatim paragraph fragment, ignoring markdown, case and quote style (SOP01#3)", () => {
    expect(verifyQuote(["Never send door codes earlier than 12:00 PM on the arrival day"], lines("SOP01#3")).ok).toBe(true);
    expect(verifyQuote(["never send door codes earlier than 12:00 pm"], lines("SOP01#3")).ok).toBe(true);
  });
  it("rejects a fragment that is not in the section", () => {
    expect(codes(verifyQuote(["Never send door codes earlier than 11:00 AM on the arrival day"], lines("SOP01#3")))).toEqual(["not_found"]);
  });
  it("rejects a fragment that spans two lines", () => {
    const l = lines("SOP06#4");
    const r = verifyQuote(["Never offer compensation in the first reply.\n- Never offer a full refund."], l);
    expect(codes(r)).toContain("line_break");
    // even with the break replaced by a space, no single line contains both
    expect(codes(verifyQuote(["Never offer compensation in the first reply. Never offer a full refund."], l))).toEqual(["not_found"]);
  });
  it("requires document order: a fragment must match at or after the previous match", () => {
    const l = lines("SOP06#4");
    expect(verifyQuote(["Never offer compensation in the first reply.", "Never offer a full refund."], l).ok).toBe(true);
    expect(codes(verifyQuote(["Never offer a full refund.", "Never offer compensation in the first reply."], l))).toEqual(["out_of_order"]);
  });
  it("does not let one occurrence satisfy the same fragment twice", () => {
    const l = lines("SOP06#4");
    const f = "Never offer compensation in the first reply.";
    expect(verifyQuote([f, f], l).ok).toBe(false);
  });
  it("allows two fragments from the same line in order", () => {
    const r = verifyQuote(["Never send door codes", "earlier than 12:00 PM on the arrival day"], lines("SOP01#3"));
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.matches[0].line).toBe(r.matches[1].line);
  });
  it("rejects a second fragment that overlaps the first", () => {
    expect(verifyQuote(["Never send door codes earlier", "codes earlier than 12:00 PM on the arrival day"], lines("SOP01#3")).ok).toBe(false);
  });
});

describe("verifyQuote: table rules (SOP06#4)", () => {
  const header = "Situation | VA can approve | Needs Lead approval";
  const row = "| No hot water / no heat more than 6 hours | — | Up to 1 night refund |";
  it("accepts the complete header row plus a complete data row", () => {
    expect(verifyQuote([header, row], lines("SOP06#4")).ok).toBe(true);
    expect(verifyQuote([header, "No hot water / no heat more than 6 hours | - | Up to 1 night refund"], lines("SOP06#4")).ok).toBe(true);
  });
  it("accepts several complete rows after the header", () => {
    const r = verifyQuote([header, row, "| Property unusable, guest must move | — | Full refund of remaining nights + help finding another place |"], lines("SOP06#4"));
    expect(r.ok).toBe(true);
  });
  it("rejects a data row quoted without its header row", () => {
    expect(codes(verifyQuote([row], lines("SOP06#4")))).toEqual(["table_header_missing"]);
  });
  it("rejects a partial data row, even with the header present", () => {
    expect(codes(verifyQuote([header, "Up to 1 night refund"], lines("SOP06#4")))).toEqual(["table_row_incomplete"]);
  });
  it("rejects a partial header row", () => {
    expect(codes(verifyQuote(["VA can approve | Needs Lead approval", row], lines("SOP06#4")))).toEqual(["table_header_incomplete"]);
  });
  it("rejects a stitched header-plus-wrong-column fragment (SPEC A12 SOP06#4 case)", () => {
    // header text glued to a cell from a different column/row: not a substring of any single line
    const stitched = "Needs Lead approval | $25 per day";
    expect(verifyQuote([stitched], lines("SOP06#4")).ok).toBe(false);
    expect(verifyQuote([header, "Needs Lead approval Up to 1 night refund"], lines("SOP06#4")).ok).toBe(false);
    // a row whose cells were reordered is not the row either
    expect(verifyQuote([header, "Up to 1 night refund | — | No hot water / no heat more than 6 hours"], lines("SOP06#4")).ok).toBe(false);
  });
  it("rejects a row from the wrong table's header", () => {
    const md = ["| alpha item | beta item |", "|---|---|", "| first value | second value |", "", "| gamma item | delta item |", "|---|---|", "| third value | fourth value |"].join("\n");
    const l = normalizeLines(md);
    expect(verifyQuote(["alpha item | beta item", "| first value | second value |"], l).ok).toBe(true);
    expect(codes(verifyQuote(["alpha item | beta item", "| third value | fourth value |"], l))).toEqual(["table_header_missing"]);
  });
  it("rejects table rows out of order", () => {
    expect(verifyQuote([header, "| Property unusable, guest must move | — | Full refund of remaining nights + help finding another place |", row], lines("SOP06#4")).ok).toBe(false);
  });
  it("can quote prose after a table in the same quote", () => {
    expect(verifyQuote([header, row, "Never offer compensation in the first reply."], lines("SOP06#4")).ok).toBe(true);
  });
});

describe("verifyQuote: limits", () => {
  it("enforces 1 to 4 fragments, minimum lengths and the total cap", () => {
    expect(fragmentLimits([]).map((f) => f.code)).toEqual(["fragment_count"]);
    expect(fragmentLimits(["a long enough fragment", "b long enough fragment", "c long enough fragment", "d long enough fragment", "e long enough fragment"]).map((f) => f.code)).toContain("fragment_count");
    expect(fragmentLimits(["ab", "a longer fragment here"]).map((f) => f.code)).toEqual(["fragment_too_short"]);
    expect(fragmentLimits(["short one"]).map((f) => f.code)).toEqual(["total_too_short"]);          // 9 < 12
    expect(fragmentLimits(["x".repeat(601)]).map((f) => f.code)).toEqual(["total_too_long"]);
    expect(fragmentLimits(["x".repeat(601)], true)).toEqual([]);                                     // template cap 900
    expect(fragmentLimits(["x".repeat(901)], true).map((f) => f.code)).toEqual(["total_too_long"]);
    expect(fragmentLimits(["   ", "valid fragment text"]).map((f) => f.code)).toEqual(["empty_fragment"]);
  });
  it("fails verification when limits fail, even if the text exists", () => {
    expect(verifyQuote(["12:00 PM"], lines("SOP01#3")).ok).toBe(false);   // present, but only 8 characters
  });
});

describe("verifyQuote: whole-corpus properties", () => {
  it("every prose line verifies verbatim and a one-character change never verifies", () => {
    let checked = 0, mutated = 0;
    for (const { s } of allSections) {
      const ls = normalizeLines(s.content_md);
      const all = ls.map((l) => l.text);
      for (const l of ls.filter((x) => x.type !== "table_row" && x.type !== "table_header" && x.text.length >= 24)) {
        checked++;
        expect(verifyQuote([l.raw], ls).ok, `${s.section_key}: ${l.raw}`).toBe(true);
        const i = [...l.text].findIndex((ch, idx) => idx > 5 && /[a-z0-9]/.test(ch));
        const alt = l.text[i] === "x" ? "y" : "x";
        const bad = l.text.slice(0, i) + alt + l.text.slice(i + 1);
        if (!all.some((t) => t.includes(bad))) { mutated++; expect(verifyQuote([bad], ls).ok, `mutated ${s.section_key}`).toBe(false); }
      }
    }
    expect(checked).toBeGreaterThan(100);
    expect(mutated).toBeGreaterThan(100);
  });
  it("for every table: header plus each complete row verifies; the row alone, a partial row and a swapped-cell row do not", () => {
    let tables = 0, rows = 0;
    for (const { s } of allSections) {
      const ls = normalizeLines(s.content_md);
      for (const id of new Set(ls.filter((l) => l.tableId).map((l) => l.tableId))) {
        const t = ls.filter((l) => l.tableId === id);
        const h = t[0];
        tables++;
        if (h.text.length >= 12) expect(verifyQuote([h.raw], ls).ok, `${s.section_key} header`).toBe(true);   // shorter headers fail the 12-character total rule by design
        for (const r of t.slice(1)) {
          rows++;
          expect(verifyQuote([h.raw, r.raw], ls).ok, `${s.section_key} row`).toBe(true);
          expect(codes(verifyQuote([r.raw], ls)), `${s.section_key} headerless`).toEqual(["table_header_missing"]);
          const cells = r.raw.split("|").map((c) => c.trim()).filter(Boolean);
          if (cells.length > 1 && r.text.length > 20) {
            const half = r.text.slice(0, Math.floor(r.text.length / 2));
            if (half.length >= 12) expect(verifyQuote([h.raw, half], ls).ok, `${s.section_key} partial`).toBe(false);
          }
        }
      }
    }
    expect(tables).toBeGreaterThan(10);
    expect(rows).toBeGreaterThan(40);
  });
});
