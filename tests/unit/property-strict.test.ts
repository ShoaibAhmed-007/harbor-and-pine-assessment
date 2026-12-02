import { beforeEach, describe, expect, it, vi } from "vitest";
import { finalizeAnswer, verifyStage1 } from "@/lib/rag/verify";
import { renderPlainText } from "@/lib/rag/render";
import { buildPropertyScope, otherPropertyReferences } from "@/lib/rag/scope";
import { runPipeline } from "@/lib/rag/pipeline";
import { clearNameMaskCache } from "@/lib/rag/masks";
import { scopeFeedback } from "@/lib/rag/regenerate";
import { normalizeText } from "@/lib/rag/normalize";
import { propertyById } from "@/lib/shared/properties";
import type { ChatModel } from "@/lib/rag/generate";
import type { ModelOutput } from "@/lib/rag/schema";
import { DOOR_Q, fakeEmbedder } from "./chat-fixtures";
import { allSections, ask, claim, ctx, emptyOutput, nameMasks, section } from "./rag-fixtures";
import { makeCorpusClient } from "./corpus-client";
import { approveAll, scriptedVerifier } from "./verifier-fixtures";

// Emergency B1 hardening: for a request scoped to one property, no claim, quotation, relationship source or not-covered quotation may refer to ANY other
// property, in any position (exception, parenthetical, cell). A narrow claim and quotation about the selected property (or about all properties) still pass.
beforeEach(() => clearNameMaskCache());
const scope = buildPropertyScope(allSections.map(({ s }) => s));
const N = (id: string) => normalizeText(propertyById(id)!.name);
const HL = N("harbor-loft"), OSC = N("oak-street-cottage"), BT = N("bellview-tower-1207"), RA = N("riverside-duplex-a"), RB = N("riverside-duplex-b");
const lines = (key: string) => section(key).s.content_md.split("\n");
const lineWith = (key: string, t: string) => lines(key).find((l) => l.includes(t))!;
const header = (key: string) => lines(key).find((l) => l.startsWith("|"))!;
const row = (key: string, first: string) => lines(key).find((l) => l.startsWith("|") && l.replace(/[*|]/g, "").trim().startsWith(first))!;
const one = (key: string, selected: string | null, text: string, frags: string[]) => verifyStage1({ question: "q", context: ctx(key), nameMasks, propertyScope: scope, selectedProperty: selected,
  output: { ...emptyOutput(), asks: [ask("a1", "q")], claims: [claim({ id: "c1", ask_id: "a1", handle: "S1", text, quote_fragments: frags })] } });
const rejected = (r: ReturnType<typeof one>) => r.claims.length === 0 && r.dropped.some((d) => d.failed.includes("d6:other_property"));
const passes = (r: ReturnType<typeof one>) => r.claims.length === 1;

describe("strict detection reads the original text", () => {
  it("finds a property inside an exception clause or a parenthetical, which the old name check stripped", () => {
    expect(otherPropertyReferences("under the kitchen sink at all properties except Bellview, where it is in the laundry closet", scope, HL)).toEqual([BT]);
    expect(otherPropertyReferences("Check-in: 4:00 PM (Bellview Tower 1207: 3:00 PM)", scope, HL)).toEqual([BT]);
    expect(otherPropertyReferences("a second dog (Oak Street only)", scope, RA)).toEqual([OSC]);
  });
  it("ignores the selected property, the company name and a group that contains the selected property", () => {
    expect(otherPropertyReferences("The Harbor Loft: No.", scope, HL)).toEqual([]);
    expect(otherPropertyReferences("Thank you, Harbor & Pine Stays.", scope, BT)).toEqual([]);
    expect(otherPropertyReferences("3 hours for each Riverside unit", scope, RA)).toEqual([]);
    expect(otherPropertyReferences("3 hours for each Riverside unit", scope, HL)).toEqual([RA, RB]);
    expect(otherPropertyReferences("Riverside Duplex B uses spaces 3-4", scope, RA)).toEqual([RB]);
  });
});

describe("narrow passes, whole-sentence and merged claims are rejected", () => {
  it("SOP10#5 valve (Harbor Loft): the sentence mentioning the Bellview exception is rejected; the narrow instruction passes; Bellview keeps its own", () => {
    const whole = "under the kitchen sink at all properties except Bellview, where it is in the laundry closet";
    expect(rejected(one("SOP10#5", HL, whole, [whole]))).toBe(true);
    expect(rejected(one("SOP10#5", HL, "The shut-off valve is under the kitchen sink.", [whole]))).toBe(true);           // a clean claim over a quotation that names Bellview
    expect(passes(one("SOP10#5", HL, "The shut-off valve is under the kitchen sink.", ["under the kitchen sink"]))).toBe(true);
    expect(passes(one("SOP10#5", BT, "The shut-off valve is in the laundry closet.", ["where it is in the laundry closet"]))).toBe(true);
    expect(passes(one("SOP10#5", null, whole, [whole]))).toBe(true);                                                     // All properties: unchanged
  });
  it("SOP02#2 check-in", () => {
    const whole = lineWith("SOP02#2", "Check-in").replace(/^- /, "");
    expect(rejected(one("SOP02#2", HL, "Check-in is 4:00 PM.", [whole]))).toBe(true);
    expect(rejected(one("SOP02#2", HL, "Check-in is 4:00 PM (Bellview Tower 1207: 3:00 PM).", ["Check-in: **4:00 PM**"]))).toBe(true);   // the name only in the claim text
    expect(passes(one("SOP02#2", HL, "Check-in is 4:00 PM.", ["Check-in: **4:00 PM**"]))).toBe(true);
    expect(passes(one("SOP02#2", BT, "Check-in is 3:00 PM.", ["Bellview Tower 1207: **3:00 PM**"]))).toBe(true);
  });
  it("SOP02#5.2 cleaner hours", () => {
    const sentence = "needs at least **2.5 hours** for the Harbor Loft and Bellview 1207, **3 hours** for Oak Street Cottage and each Riverside unit";
    expect(rejected(one("SOP02#5.2", HL, "The cleaner needs at least 2.5 hours for the Harbor Loft and Bellview 1207, and 3 hours elsewhere.", [sentence]))).toBe(true);
    expect(rejected(one("SOP02#5.2", HL, "The cleaner needs at least 2.5 hours.", ["needs at least **2.5 hours** for the Harbor Loft and Bellview 1207"]))).toBe(true);
    expect(passes(one("SOP02#5.2", HL, "The cleaner needs at least 2.5 hours.", ["needs at least **2.5 hours** for the Harbor Loft"]))).toBe(true);
  });
  it("SOP04#2 Wi-Fi: five rows merged in one claim are rejected; the selected property's own row passes", () => {
    const all = ["The Harbor Loft", "Oak Street Cottage", "Bellview Tower 1207", "Riverside Duplex A", "Riverside Duplex B"].map((n) => row("SOP04#2", n));
    expect(rejected(one("SOP04#2", HL, "Network names: HarborLoft_Guest, OakCottage, Bellview1207, Riverside_A, Riverside_B.", [header("SOP04#2"), ...all]))).toBe(true);
    expect(rejected(one("SOP04#2", HL, "The Harbor Loft network name is HarborLoft_Guest.", [header("SOP04#2"), all[0], all[1]]))).toBe(true);
    expect(passes(one("SOP04#2", HL, "The Harbor Loft network name is HarborLoft_Guest.", [header("SOP04#2"), all[0]]))).toBe(true);
  });
  it("SOP08#2 pets: merged rows are rejected; the selected property's own row passes", () => {
    const names = ["Oak Street Cottage", "Riverside Duplex A", "The Harbor Loft"];
    expect(rejected(one("SOP08#2", RA, "Oak Street Cottage and Riverside Duplex A allow dogs; The Harbor Loft does not.", [header("SOP08#2"), ...names.map((n) => row("SOP08#2", n))]))).toBe(true);
    expect(passes(one("SOP08#2", RA, "Riverside Duplex A: Yes – dogs only. Max 1 dog, any size", [header("SOP08#2"), row("SOP08#2", "Riverside Duplex A")]))).toBe(true);
  });
  it("a name only inside an exception or a parenthetical is enough to reject, in the claim text or in the quotation", () => {
    expect(rejected(one("SOP08#4", RA, "The pet fee is $75 per stay for the first pet, and $35 for a second dog (Oak Street only).", [lineWith("SOP08#4", "Pet fee")]))).toBe(true);
  });
});

describe("relationships and not-covered quotations get the same check", () => {
  const sides = (key2: string, frag2: string) => ({ ...emptyOutput(), asks: [ask("a1", "allowed to cancel a guest's booking")], relationships: [{ ask_id: "a1", type: "contradiction" as const, sources: [
    { handle: "S1", quote_fragments: ["the Guest Experience Lead decides whether to cancel the booking"] }, { handle: "S2", quote_fragments: [frag2] }] }], _k: key2 });
  it("a relationship source that names another property is dropped, so a conflict resting on it is not shown; a clean one is shown (control)", () => {
    const run = (selected: string | null, frag2: string, key2 = "SOP07#3") => verifyStage1({ question: "q", context: ctx("SOP05#3", key2), nameMasks, propertyScope: scope, selectedProperty: selected, output: sides(key2, frag2) });
    const clean = "only the Operations Manager can cancel";
    expect(run(HL, clean).relationships).toHaveLength(1);
    const bad = run(HL, "under the kitchen sink at all properties except Bellview", "SOP10#5");
    expect(bad.relationships).toHaveLength(0);
    expect(bad.dropped.some((d) => d.item === "relationship_source" && d.failed.includes("d6:other_property"))).toBe(true);
    expect(run(null, "under the kitchen sink at all properties except Bellview", "SOP10#5").relationships).toHaveLength(1);   // All properties: unchanged
  });
  it("a not-covered quotation naming another property is dropped and the reason falls back to 'absent'; a clean one is kept", () => {
    const out = (frags: string[]): ModelOutput => ({ ...emptyOutput(), asks: [ask("a1", "EV charging")], not_covered: [{ ask_id: "a1", reason: "sop_says_not_covered", handle: "S1", quote_fragments: frags }] });
    const run = (selected: string | null, frags: string[]) => verifyStage1({ question: "q", context: ctx("SOP03#4"), nameMasks, propertyScope: scope, selectedProperty: selected, output: out(frags) });
    const ev = row("SOP03#4", "Guest asks about EV charging"), bellview = row("SOP03#4", "Guest has 2 cars at Bellview");
    expect(run(OSC, [header("SOP03#4"), ev]).notCovered[0]).toMatchObject({ reason: "sop_says_not_covered", section_key: "SOP03#4" });
    const r = run(OSC, [header("SOP03#4"), bellview]);
    expect(r.notCovered[0]).toMatchObject({ reason: "absent", quote_fragments: null, section_key: null });
    expect(r.dropped.some((d) => d.item === "not_covered_quote" && d.failed.includes("d6:other_property"))).toBe(true);
    expect(run(null, [header("SOP03#4"), bellview]).notCovered[0]).toMatchObject({ reason: "sop_says_not_covered" });
  });
});

// ---- through the real pipeline: the single regeneration, and no fallback to rejected content ----
const WHOLE = "under the kitchen sink at all properties except Bellview, where it is in the laundry closet";
const FLOOD = (text: string, frag: string): ModelOutput => ({ ...emptyOutput(), asks: [ask("a1", "where is the water shut-off valve")], claims: [claim({ id: "c1", ask_id: "a1", handle: "S1", text, quote_fragments: [frag] })] });
function seq(...outs: ModelOutput[]): ChatModel & { generate: ReturnType<typeof vi.fn> } {
  let i = 0;
  return { model: "scripted-chat", generate: vi.fn(async () => { const o = outs[i++]; if (!o) throw new Error("unexpected extra answer call");
    return { text: JSON.stringify(o), promptTokens: 1, completionTokens: 1, latencyMs: 1, finishReason: "stop", refusal: null, model: "scripted-chat" }; }) };
}
const run = (model: ChatModel, property = "harbor-loft") => runPipeline({ question: "Where is the water shut-off valve?", property }, { supabase: makeCorpusClient({ directKeys: ["SOP10#5"] }).client, embedder: fakeEmbedder(),
  model, verifier: scriptedVerifier(approveAll), tier2: { bandMaxSim: 0.45, maxTokens: 1 } });
const answerOf = async (p: ReturnType<typeof run>) => { const o = await p; if (o.kind !== "answer") throw new Error(`expected an answer, got ${o.stage}:${o.code}`); return o; };
const noLeak = (o: Awaited<ReturnType<typeof answerOf>>) => { const s = JSON.stringify(o.answer).toLowerCase(); expect(s).not.toContain("bellview"); expect(s).not.toContain("laundry closet"); };

describe("a scope rejection uses the single regeneration", () => {
  it("rejects the whole sentence, regenerates with a data-only instruction, and accepts a narrow property-only retry", async () => {
    const m = seq(FLOOD("The shut-off valve is under the kitchen sink at all properties except Bellview.", WHOLE), FLOOD("The shut-off valve is under the kitchen sink.", "under the kitchen sink"));
    const o = await answerOf(run(m));
    expect(m.generate).toHaveBeenCalledTimes(2);
    const second = (m.generate.mock.calls[1][0] as { user: string }).user;
    expect(second).toContain("<verification_feedback>"); expect(second).toContain(scopeFeedback("The Harbor Loft"));
    expect(o.answer.claims.map((c) => c.text)).toEqual(["The shut-off valve is under the kitchen sink."]);
    expect(o.answer.status).toBe("answered");
    noLeak(o);
    expect(JSON.stringify(o.llmCalls)).toContain("other_property_reference");
  });
  it("a retry that still names another property cannot leak through fallback: the answer abstains and nothing rejected is shown", async () => {
    const leaky = FLOOD("The shut-off valve is under the kitchen sink.", WHOLE);
    const m = seq(leaky, FLOOD("Under the kitchen sink, except at Bellview where it is in the laundry closet.", WHOLE));
    const o = await answerOf(run(m));
    expect(m.generate).toHaveBeenCalledTimes(2);
    expect(o.answer.claims).toEqual([]); expect(o.answer.status).toBe("not_covered");
    noLeak(o);
  });
  it("a scope rejection alone triggers the regeneration even when another claim survives, and the rejected claim never appears", async () => {
    const survivor = claim({ id: "c0", ask_id: "a1", handle: "S1", text: "Then call FlowRight.", quote_fragments: ["Then call FlowRight"] });
    const first: ModelOutput = { ...FLOOD("x", WHOLE), claims: [survivor, claim({ id: "c1", ask_id: "a1", handle: "S1", text: "The valve is in the laundry closet at Bellview.", quote_fragments: [WHOLE] })] };
    const m = seq(first, FLOOD("The shut-off valve is under the kitchen sink.", "under the kitchen sink"));
    const o = await answerOf(run(m));
    expect(m.generate).toHaveBeenCalledTimes(2);
    noLeak(o);
  });
  it("without a selected property nothing changes: the whole sentence is accepted and no regeneration is triggered", async () => {
    const m = seq(FLOOD("The shut-off valve is under the kitchen sink at all properties except Bellview.", WHOLE));
    const o = await answerOf(run(m, "all"));
    expect(m.generate).toHaveBeenCalledTimes(1);
    expect(o.answer.claims).toHaveLength(1);
  });
  it("an ordinary question about the selected property is unaffected (no scope rejection, one call)", async () => {
    const m = seq({ ...emptyOutput(), asks: [ask("a1", "earliest time a door code can be sent")], claims: [claim({ id: "c1", ask_id: "a1", handle: "S1", text: "Door codes are never sent earlier than 12:00 PM on the arrival day.", quote_fragments: ["Never send door codes earlier than 12:00 PM on the arrival day"] })] });
    const o = await answerOf(runPipeline({ question: DOOR_Q, property: "harbor-loft" }, { supabase: makeCorpusClient({ directKeys: ["SOP01#3"] }).client, embedder: fakeEmbedder(), model: m, verifier: scriptedVerifier(approveAll), tier2: { bandMaxSim: 0.45, maxTokens: 1 } }));
    expect(m.generate).toHaveBeenCalledTimes(1); expect(o.answer.claims).toHaveLength(1);
  });
});

// ---- template cards: the card (title and body) is read from the stored section, so it is checked like a quotation ----
describe("template cards follow the same strict scope", () => {
  const P2 = (selected: string | null) => verifyStage1({ question: "q", context: ctx("SOP03#3.3"), nameMasks, propertyScope: scope, selectedProperty: selected,
    output: { ...emptyOutput(), asks: [ask("a1", "q")], claims: [claim({ id: "c1", ask_id: "a1", kind: "template", template_id: "P2", handle: "S1", text: "Email the front desk.",
      quote_fragments: ["> Subject: Parking registration – Unit 1207 – {arrival date} to {departure date}"] })] } });
  it("the Bellview P2 card is rejected for Harbor Loft even when the claim and quotation are clean, and kept for Bellview and for All properties", () => {
    const hl = P2(HL);
    expect(hl.claims).toHaveLength(0);
    expect(hl.dropped.some((d) => d.item === "claim" && d.failed.includes("d6:other_property"))).toBe(true);
    expect(P2(BT).claims).toHaveLength(1);
    expect(P2(null).claims).toHaveLength(1);
  });
  it("a general template (no property named) still passes for a selected property", () => {
    const r = verifyStage1({ question: "q", context: ctx("SOP05#3"), nameMasks, propertyScope: scope, selectedProperty: HL,
      output: { ...emptyOutput(), asks: [ask("a1", "deposit hold fails")], claims: [claim({ id: "c1", ask_id: "a1", kind: "template", template_id: "D1", handle: "S1", text: "x",
        quote_fragments: ["> Hi {first name}, we tried to place the refundable ${amount} security deposit hold for your stay"] })] } });
    expect(r.claims).toHaveLength(1);
  });
  it("plain-text persistence: the P2 card is written for Bellview and unscoped, and replaced by a fixed line for another property", () => {
    const context = ctx("SOP03#3.3");
    const v = verifyStage1({ question: "q", context, nameMasks, propertyScope: scope, selectedProperty: null,
      output: { ...emptyOutput(), asks: [ask("a1", "q")], claims: [claim({ id: "c1", ask_id: "a1", kind: "template", template_id: "P2", handle: "S1", text: "Email the front desk.",
        quote_fragments: ["> Subject: Parking registration – Unit 1207 – {arrival date} to {departure date}"] })] } });
    expect(v.claims).toHaveLength(1);
    const answer = finalizeAnswer(v).answer;
    const unscoped = renderPlainText(answer, context);
    expect(unscoped).toContain("Email to Bellview front desk");
    expect(renderPlainText(answer, context, { propertyScope: null, selectedProperty: null })).toBe(unscoped);
    expect(renderPlainText(answer, context, { propertyScope: scope, selectedProperty: BT })).toBe(unscoped);
    const hl = renderPlainText(answer, context, { propertyScope: scope, selectedProperty: HL });
    expect(hl).toContain("Template P2 is not shown for this property.");
    expect(hl.toLowerCase()).not.toContain("bellview"); expect(hl).not.toContain("1207");
  });
});
