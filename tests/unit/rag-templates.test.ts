import { describe, expect, it } from "vitest";
import { extractTemplateCard } from "@/lib/rag/templates";
import { allSections, section } from "./rag-fixtures";

describe("template cards come from the source, not the model", () => {
  it("returns the original blockquote of the template (SOP05#3, D1)", () => {
    const card = extractTemplateCard(section("SOP05#3").s.content_md, "D1")!;
    expect(card.id).toBe("D1");
    expect(card.title).toBe("D1 – Deposit hold failed");
    expect(card.text.startsWith("Hi {first name}, we tried to place the refundable ${amount} security deposit hold")).toBe(true);
    expect(card.text.endsWith("Thank you!")).toBe(true);
    expect(card.markdown.startsWith("> Hi {first name}")).toBe(true);
    expect(section("SOP05#3").s.content_md).toContain(card.markdown);        // a verbatim slice of content_md
  });
  it("returns null for an id that is not a template in the section", () => {
    expect(extractTemplateCard(section("SOP05#3").s.content_md, "D2")).toBeNull();
    expect(extractTemplateCard(section("SOP01#3").s.content_md, "W1")).toBeNull();   // 'template W1' is prose here, not a template block
  });
  it("is not fooled by a bold line without a following blockquote", () => {
    expect(extractTemplateCard("**D1 – Fake**\n\nnot a quote", "D1")).toBeNull();
  });
  it("extracts a card for every template id the chunker found, across the whole corpus", () => {
    let n = 0;
    for (const { s } of allSections) for (const id of s.template_ids) {
      n++;
      const card = extractTemplateCard(s.content_md, id);
      expect(card, `${s.section_key} ${id}`).not.toBeNull();
      expect(card!.text.length).toBeGreaterThan(10);
    }
    expect(n).toBe(24);
  });
});
