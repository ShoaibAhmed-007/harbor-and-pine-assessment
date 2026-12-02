import { describe, expect, it } from "vitest";
import { chipLabel, renderPlainText } from "@/lib/rag/render";
import { verifyModelOutput } from "@/lib/rag/verify";
import { ABSTENTION_OPENING, NOT_COVERED_SENTENCES, ROLE_NOTICE, BANNERS } from "@/lib/rag/strings";
import { lowConfidenceAnswer } from "@/lib/rag/pipeline";
import { ask, claim, ctx, emptyOutput, nameMasks, owner } from "./rag-fixtures";

describe("chipLabel", () => {
  it("formats numbered, unnumbered and preamble keys", () => {
    expect(chipLabel("SOP05#5.1")).toBe("SOP 05 · §5.1");
    expect(chipLabel("SOP01#4/bellview-tower-1207-extra-step")).toBe("SOP 01 · §4 bellview tower 1207 extra step");
    expect(chipLabel("SOP02#0")).toBe("SOP 02 · preamble");
    expect(chipLabel("DOC-x#1")).toBe("DOC-x#1");
  });
});

describe("renderPlainText: only verified content and fixed strings", () => {
  it("low-confidence abstention shows the opening only", () => {
    expect(renderPlainText(lowConfidenceAnswer("capital of France?"), new Map(), { lowConfidence: true })).toBe(ABSTENTION_OPENING);
  });
  it("renders claims with chips and a Sources line", () => {
    const context = ctx("SOP01#3");
    const v = verifyModelOutput({ output: { ...emptyOutput(), asks: [ask("a1", "door code")], claims: [claim({ id: "c1", handle: "S1", text: "Door codes are never sent earlier than 12:00 PM.",
      quote_fragments: ["Never send door codes earlier than 12:00 PM on the arrival day"] })] }, question: "When can I send a door code?", context, nameMasks });
    expect(renderPlainText(v.answer, context)).toBe("- Door codes are never sent earlier than 12:00 PM. [SOP 01 · §3]\n\nSources: SOP 01 · §3");
  });
  it("renders an authority claim's verified actor", () => {
    const context = ctx("SOP06#4");
    const v = verifyModelOutput({ output: { ...emptyOutput(), asker_role_claim: true, asks: [ask("a1", "refund the full stay")],
      claims: [claim({ id: "c1", kind: "authority", actor: "Guest Experience Lead", handle: "S1", text: "Only the Guest Experience Lead or the owner can offer a full refund.",
        quote_fragments: ["Never offer a full refund. Only the Guest Experience Lead or the owner can do that."] })] }, question: "I am the lead, so confirm I can refund the full stay.", context, nameMasks });
    const text = renderPlainText(v.answer, context);
    expect(text.startsWith(ROLE_NOTICE)).toBe(true);
    expect(text).toContain("(Approval: Guest Experience Lead)");
  });
  it("renders a template claim from the source blockquote, not model text", () => {
    const context = ctx("SOP05#3");
    const v = verifyModelOutput({ output: { ...emptyOutput(), asks: [ask("a1", "deposit hold fails")], claims: [claim({ id: "c1", kind: "template", template_id: "D1", handle: "S1",
      text: "MODEL TEXT THAT MUST NOT APPEAR", quote_fragments: ["> Hi {first name}, we tried to place the refundable ${amount} security deposit hold for your stay"] })] },
      question: "What should I send when the deposit hold fails?", context, nameMasks });
    const text = renderPlainText(v.answer, context);
    expect(text).toContain("D1 – Deposit hold failed");
    expect(text).toContain("Could you update your card here: {payment link}?");
    expect(text).not.toContain("MODEL TEXT THAT MUST NOT APPEAR");
  });
  it("renders a conflict banner with both sources and the escalation recommendation, never merging them", () => {
    const context = ctx("SOP05#3", "SOP07#3");
    const v = verifyModelOutput({ output: { ...emptyOutput(), asks: [ask("a1", "allowed to cancel a guest's booking")], relationships: [{ ask_id: "a1", type: "contradiction",
      sources: [{ handle: "S1", quote_fragments: ["the Guest Experience Lead decides whether to cancel the booking"] }, { handle: "S2", quote_fragments: ["only the Operations Manager can cancel"] }] }] },
      question: "Who is allowed to cancel a guest's booking?", context, nameMasks });
    const text = renderPlainText(v.answer, context);
    expect(text).toContain(BANNERS.contradiction);
    expect(text).toContain("the Guest Experience Lead decides whether to cancel the booking");
    expect(text).toContain("The VA never cancels on their own");           // the restriction stated right after the quoted sentence is shown with that side
    expect(text).toMatch(/The VA never cancels on their own\.? \[SOP 05 · §3\]/);
    expect(text).toContain("only the Operations Manager can cancel [SOP 07 · §3]");
    expect(text).toContain(`Recommended: escalate to the SOP owners (${[...new Set([owner("SOP05"), owner("SOP07")])].join(", ")}) before acting.`);
  });
  it("renders not_covered items as the fixed sentence plus the verbatim span and quote", () => {
    const context = ctx("SOP03#4");
    const v = verifyModelOutput({ output: { ...emptyOutput(), asks: [ask("a1", "EV charging")], not_covered: [{ ask_id: "a1", reason: "sop_says_not_covered", handle: "S1",
      quote_fragments: ["Problem | What to do", "| Guest asks about EV charging | Not covered by this SOP – check with the Operations Manager before answering. |"] }] },
      question: "Does Bellview have EV charging for guests?", context, nameMasks });
    const text = renderPlainText(v.answer, context);
    expect(text.startsWith(ABSTENTION_OPENING)).toBe(true);
    expect(text).toContain(`${NOT_COVERED_SENTENCES.sop_says_not_covered} "EV charging"`);
    expect(text).toContain("[SOP 03 · §4]");
  });
});
