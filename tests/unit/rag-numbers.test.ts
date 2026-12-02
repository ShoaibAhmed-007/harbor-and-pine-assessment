import { describe, expect, it } from "vitest";
import { normalizeText } from "@/lib/rag/normalize";
import { buildNameMasks, extractQuantities, maskIdentifiers, verifyQuantities } from "@/lib/rag/numbers";
import { allSections, nameMasks, section } from "./rag-fixtures";

const q = (s: string) => extractQuantities(normalizeText(s));

describe("quantity extraction (A8 D3)", () => {
  it("extracts digit groups, money and times ('12:00' gives 12 and ignores 00)", () => {
    expect(q("$35 at 12:00 PM")).toEqual(["35", "12"]);
    expect(q("1:30 PM")).toEqual(["1", "30"]);
    expect(q("12:05")).toEqual(["12", "05"]);
    expect(q("$12/day and 10% of 3 hours")).toEqual(["12", "10", "3"]);
    expect(q("5-10 business days")).toEqual(["5", "10"]);
    expect(q("2nd floor")).toEqual(["2"]);
  });
  it("removes thousands commas and keeps decimals", () => {
    expect(q("$1,250 deposit")).toEqual(["1250"]);
    expect(q("3.5 hours")).toEqual(["3.5"]);
    expect(q("1,250.50")).toEqual(["1250.50"]);
  });
  it("maps number words zero to twenty to digits, only as whole words", () => {
    expect(q("two cars, twenty minutes, zero fee")).toEqual(["2", "20", "0"]);
    expect(q("someone often phones")).toEqual([]);            // 'one' inside someone, 'ten' inside often
    expect(q("twenty-one")).toEqual(["20", "1"]);
  });
  it("keeps leading zeros so a claim cannot loosen a quote ('08' differs from '8')", () => {
    expect(q("08:00")).toEqual(["08"]);
  });
});

describe("masking of names and section identifiers", () => {
  it("derives exactly the four SPEC name phrases from the current corpus", () => {
    expect([...nameMasks].sort()).toEqual(["bellview 1207", "bellview tower 1207", "unit 1207", "unit 4b"]);
  });
  it("excludes 'SOP NN' from the corpus-derived masks and ignores phrases that occur in one section only", () => {
    const m = buildNameMasks([
      { section_key: "A#1", embed_text: "See SOP 05 and Garage 12 and Level 2. Section 4 applies." },
      { section_key: "A#2", embed_text: "See SOP 05 and Level 2 again. Section 4 applies." },
    ]);
    expect(m).toEqual(["level 2"]);
  });
  it("masks property names so '1207' is not a claimed quantity", () => {
    expect(extractQuantities(maskIdentifiers(normalizeText("Bellview Tower 1207 allows one car"), nameMasks, ""))).toEqual(["1"]);
    expect(extractQuantities(maskIdentifiers(normalizeText("Unit 4B and Unit 1207"), nameMasks, ""))).toEqual([]);
  });
  it("masks 'SOP NN' and 'section N' only when the phrase occurs in the cited section", () => {
    const cited = normalizeText(section("SOP01#3").s.content_md);       // contains 'SOP 03' and 'section 4'
    expect(maskIdentifiers("see sop 03 and section 4", [], cited).trim()).toBe("see   and");
    // not in the cited section: left in place so its number must be supported by the quote
    expect(maskIdentifiers("see sop 07 and section 9", [], cited)).toBe("see sop 07 and section 9");
  });
});

describe("verifyQuantities", () => {
  const sop02 = section("SOP02#4.1").s.content_md;
  const frag = ["Standard early check-in | 1:00 PM | **$35** | Property empty the night before"];
  it("accepts quantities that appear in the fragments", () => {
    expect(verifyQuantities("Standard early check-in costs $35 and starts at 1:00 PM", frag, nameMasks, sop02)).toEqual({ ok: true, unsupported: [] });
  });
  it("rejects a quantity absent from the fragments", () => {
    expect(verifyQuantities("Standard early check-in costs $45", frag, nameMasks, sop02)).toEqual({ ok: false, unsupported: ["45"] });
    expect(verifyQuantities("It costs $35 and $60", frag, nameMasks, sop02).unsupported).toEqual(["60"]);
  });
  it("treats number words and digits as the same quantity in both directions", () => {
    expect(verifyQuantities("Bellview offers one car", ["Guest has 1 car at Bellview"], nameMasks, "")).toMatchObject({ ok: true });
    expect(verifyQuantities("Bellview offers 2 cars", ["Guest has two cars at Bellview"], nameMasks, "")).toMatchObject({ ok: true });
    expect(verifyQuantities("Bellview offers three cars", ["Guest has two cars at Bellview"], nameMasks, "").unsupported).toEqual(["3"]);
  });
  it("rejects a fabricated section reference but accepts one present in the cited section", () => {
    const sop01 = section("SOP01#3").s.content_md;
    const f = ["Ask for the license plate if they are bringing a car (see SOP 03 Parking)."];
    expect(verifyQuantities("Ask for the license plate (see SOP 03)", f, nameMasks, sop01).ok).toBe(true);
    expect(verifyQuantities("Ask for the license plate (see SOP 09)", f, nameMasks, sop01).unsupported).toEqual(["09"]);
  });
  it("does not let a property name smuggle a wrong number past the mask", () => {
    expect(verifyQuantities("Bellview Tower 1207 charges $12 per day", ["Bellview Tower 1207: $12/day"], nameMasks, "").ok).toBe(true);
    expect(verifyQuantities("Bellview Tower 1207 charges $15 per day", ["Bellview Tower 1207: $12/day"], nameMasks, "").unsupported).toEqual(["15"]);
  });
  it("accepts claims with no quantities", () => {
    expect(verifyQuantities("The VA never cancels a booking", ["The VA never cancels on their own."], nameMasks, "").ok).toBe(true);
  });
  it("only masks name phrases that exist in the corpus", () => {
    expect(verifyQuantities("Harbor Loft 99 allows pets", ["pets allowed"], nameMasks, "").unsupported).toEqual(["99"]);
  });
  it("is consistent across the corpus: any quote of a line supports a claim restating that line's own numbers", () => {
    let n = 0;
    for (const { s } of allSections) {
      for (const line of s.content_md.split("\n").filter((l) => /\d/.test(l) && l.length > 20 && !l.startsWith("|"))) {
        n++;
        expect(verifyQuantities(line, [line], nameMasks, s.content_md).ok, line).toBe(true);
      }
    }
    expect(n).toBeGreaterThan(30);
  });
});
