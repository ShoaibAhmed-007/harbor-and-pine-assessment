import { describe, expect, it } from "vitest";
import { FALLBACK_LINE, GREETING, SIGN_OFF, buildGuestReply } from "@/lib/shared/guest-reply";
import type { ModelOutput } from "@/lib/rag/schema";
import type { UiAnswer } from "@/lib/shared/types";
import { assistantMessage } from "../ui/helpers";
import { allSections, ask, claim, ctx, emptyOutput, nameMasks } from "./rag-fixtures";
import { verifyModelOutput } from "@/lib/rag/verify";
import { buildPropertyScope } from "@/lib/rag/scope";

// B1 guest reply drafts, built from answers that went through the REAL verifier on real SOP text.
const out = (o: Partial<ModelOutput>): ModelOutput => ({ ...emptyOutput(), ...o });
const DOOR = "Door codes are never sent earlier than 12:00 PM on the arrival day.";
const doorClaim = claim({ id: "c1", ask_id: "a1", handle: "S1", text: DOOR, quote_fragments: ["Never send door codes earlier than 12:00 PM on the arrival day"] });
const answerOf = (o: ModelOutput, q: string, keys: string[], property?: string): UiAnswer => { const a = assistantMessage(o, q, keys).answer!; return property ? { ...a, property_scope: property } : a; };

describe("supported answers", () => {
  const a = answerOf(out({ asks: [ask("a1", "earliest time a door code can be sent")], claims: [doorClaim] }), "What is the earliest time a door code can be sent?", ["SOP01#3"]);
  it("is the verified claim text between a greeting and a sign-off made of placeholders, nothing else", () => {
    const r = buildGuestReply(a);
    expect(r.kind).toBe("draft");
    if (r.kind !== "draft") return;
    expect(r.text).toBe([GREETING, "", DOOR, "", FALLBACK_LINE, "", SIGN_OFF].join("\n"));
    expect(r.notes).toEqual([]);
    expect(r.scopeLabel).toBeNull();
  });
  it("never contains a number, fee, time or promise that is not in a verified claim", () => {
    const r = buildGuestReply(a); if (r.kind !== "draft") throw new Error("expected a draft");
    const nums = (s: string) => s.match(/\$?\d[\d:.,]*/g) ?? [];
    expect(nums(r.text)).toEqual(nums(DOOR));
    expect(r.text).not.toMatch(/refund|guarantee|promise|free of charge/i);
  });
});

describe("answers that must not produce a misleading reply", () => {
  it("not covered: no draft", () => {
    const a = answerOf(out({ asks: [ask("a1", "EV charging")], not_covered: [{ ask_id: "a1", reason: "absent", handle: null, quote_fragments: null }] }), "Does Bellview have EV charging for guests?", ["SOP03#4"]);
    expect(buildGuestReply(a)).toEqual({ kind: "none", reason: "not_covered" });
  });
  it("conflicting SOPs: no draft, with a reason the UI explains", () => {
    const a = answerOf(out({ asks: [ask("a1", "allowed to cancel a guest's booking")], relationships: [{ ask_id: "a1", type: "contradiction", sources: [
      { handle: "S1", quote_fragments: ["the Guest Experience Lead decides whether to cancel the booking"] }, { handle: "S2", quote_fragments: ["only the Operations Manager can cancel"] }] }], claims: [doorClaim] }),
      "Who is allowed to cancel a guest's booking?", ["SOP05#3", "SOP07#3"]);
    expect(a.relationships[0].type).toBe("contradiction");
    expect(buildGuestReply(a)).toEqual({ kind: "none", reason: "conflict" });
  });
  it("an answer that already carries the SOP's own template gets no second draft", () => {
    const a = answerOf(out({ asks: [ask("a1", "deposit hold fails")], claims: [claim({ id: "c1", kind: "template", template_id: "D1", handle: "S1", text: "x",
      quote_fragments: ["> Hi {first name}, we tried to place the refundable ${amount} security deposit hold for your stay"] })] }), "What should I send when the deposit hold fails?", ["SOP05#3"]);
    expect(buildGuestReply(a)).toEqual({ kind: "none", reason: "template" });
  });
  it("only instructions for staff: no draft", () => {
    const a = answerOf(out({ asks: [ask("a1", "can I cancel")], claims: [claim({ id: "c1", ask_id: "a1", handle: "S1", kind: "exception", text: "The VA never cancels on their own.", quote_fragments: ["The VA never cancels on their own"] })] }),
      "Can I cancel the booking?", ["SOP05#3"]);
    expect(buildGuestReply(a)).toEqual({ kind: "none", reason: "no_guest_facing" });
  });
});

describe("answers that need confirmation", () => {
  it("partial: the part the SOPs do not cover is an explicit placeholder in the draft, and a note says so", () => {
    const a = answerOf(out({ asks: [ask("a1", "door code"), ask("a2", "nightly rate")], claims: [doorClaim], not_covered: [{ ask_id: "a2", reason: "absent", handle: null, quote_fragments: null }] }),
      "When can I send a door code? What is the nightly rate?", ["SOP01#3"]);
    const r = buildGuestReply(a); if (r.kind !== "draft") throw new Error("expected a draft");
    expect(a.status).toBe("partial");
    expect(r.text).toContain('[Not covered by the SOPs: "nightly rate". Confirm before replying.]');
    expect(r.text).toContain(DOOR);
    expect(r.notes.join(" ")).toMatch(/not covered by the SOPs/);
  });
  it("approval required: the draft carries an explicit needs-approval placeholder and never words the approval as a promise", () => {
    const gel = claim({ id: "c2", ask_id: "a1", handle: "S1", kind: "authority", actor: "Guest Experience Lead", text: "The Guest Experience Lead decides whether to cancel the booking.",
      quote_fragments: ["the Guest Experience Lead decides whether to cancel the booking"] });
    const a = answerOf(out({ asks: [ask("a1", "deposit hold fails")], claims: [claim({ id: "c1", ask_id: "a1", handle: "S1", text: "The guest has 24 hours to fix a failed card.", quote_fragments: ["The guest has **24 hours** to fix it"] }), gel] }),
      "What happens when the deposit hold fails?", ["SOP05#3"]);
    const r = buildGuestReply(a); if (r.kind !== "draft") throw new Error(`expected a draft, got ${JSON.stringify(r)} / ${JSON.stringify(a.claims.map((c) => c.id))}`);
    expect(r.text).toContain("[Needs approval from Guest Experience Lead before you confirm this to the guest.]");
    expect(r.text).not.toContain("decides whether to cancel");
    expect(r.notes.join(" ")).toContain("Do not promise anything until you have it");
  });
});

describe("property scope", () => {
  const base = out({ asks: [ask("a1", "earliest time a door code can be sent")], claims: [doorClaim] });
  it("the draft is labelled with the property STORED on the answer, and unscoped answers carry no label", () => {
    const scoped = buildGuestReply(answerOf(base, "q", ["SOP01#3"], "harbor-loft"));
    const plain = buildGuestReply(answerOf(base, "q", ["SOP01#3"]));
    expect(scoped).toMatchObject({ kind: "draft", scopeLabel: "The Harbor Loft" });
    expect(plain).toMatchObject({ kind: "draft", scopeLabel: null });
    expect(buildGuestReply(answerOf(base, "q", ["SOP01#3"], "not-a-property"))).toMatchObject({ scopeLabel: null });
  });
  it("uses only claims the property-scoped verification kept: the Bellview-only valve claim never reaches a Harbor Loft draft, and does reach a Bellview one", () => {
    const scope = buildPropertyScope(allSections.map(({ s }) => s));
    const o = out({ asks: [ask("a1", "where is the shut-off valve")], claims: [claim({ id: "c1", ask_id: "a1", handle: "S1", text: "The shut-off valve is in the laundry closet.",
      quote_fragments: ["under the kitchen sink at all properties except Bellview, where it is in the laundry closet"] })] });
    const verify = (selectedProperty: string) => verifyModelOutput({ output: o, question: "Where is the shut-off valve?", context: ctx("SOP10#5"), nameMasks, propertyScope: scope, selectedProperty }).answer as UiAnswer;
    const harbor = verify("the harbor loft"), bellview = verify("bellview tower 1207");
    expect(harbor.claims).toHaveLength(0);
    expect(buildGuestReply({ ...harbor, property_scope: "harbor-loft" }).kind).toBe("none");
    const r = buildGuestReply({ ...bellview, property_scope: "bellview-tower-1207" });
    expect(r).toMatchObject({ kind: "draft", scopeLabel: "Bellview Tower 1207" });
    if (r.kind === "draft") expect(r.text).toContain("laundry closet");
  });
});
