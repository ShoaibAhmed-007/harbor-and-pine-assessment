import { beforeEach, describe, expect, it, vi } from "vitest";
import { runPipeline, type PipelineOutcome } from "@/lib/rag/pipeline";
import { clearNameMaskCache } from "@/lib/rag/masks";
import { verifyModelOutput, verifyStage1 } from "@/lib/rag/verify";
import { buildPropertyScope, isComparisonQuestion, propertyScopeConflict, scopedMentions } from "@/lib/rag/scope";
import { findOmissionCandidates, omissionFeedback, restrictionContinuations, sentencesOf } from "@/lib/rag/completeness";
import { conflictFeedback, findConflictCandidates, quantityConflict } from "@/lib/rag/conflicts";
import { quantityByDimension } from "@/lib/rag/quantities";
import type { ChatModel, ModelCallResult } from "@/lib/rag/generate";
import type { ModelOutput } from "@/lib/rag/schema";
import { fakeEmbedder, makeUserClient } from "./chat-fixtures";
import { allSections, ask, claim, ctx, emptyOutput, nameMasks, section } from "./rag-fixtures";
import { scriptedVerifier } from "./verifier-fixtures";

// Regression tests for the fixes after the second pilot (PILOT_RESULTS_V2.md): property-scope false positives, numerical conflicts,
// answer completeness and the presentation of a conflict. Real SOP text, real stage 1, scripted models only: no network.
beforeEach(() => clearNameMaskCache());

const scope = buildPropertyScope(allSections.map(({ s }) => ({ section_key: s.section_key, embed_text: s.embed_text })));
const out = (over: Partial<ModelOutput>): ModelOutput => ({ ...emptyOutput(), ...over });
function seqModel(...steps: ModelOutput[]): ChatModel & { generate: ReturnType<typeof vi.fn> } {
  let i = 0;
  return { model: "scripted-chat", generate: vi.fn(async () => {
    const s = steps[i++];
    if (s === undefined) throw new Error("unexpected extra answer call");
    return { text: JSON.stringify(s), promptTokens: 100, completionTokens: 30, latencyMs: 10, finishReason: "stop", refusal: null, model: "scripted-chat" } as ModelCallResult;
  }) };
}
const run = (question: string, keys: string[], model: ChatModel) =>
  runPipeline({ question }, { supabase: makeUserClient({ hybridKeys: keys }).client, embedder: fakeEmbedder(), model, verifier: scriptedVerifier(), tier2: { bandMaxSim: 0.45, maxTokens: 1 } });
const answerOf = (o: PipelineOutcome) => { if (o.kind !== "answer") throw new Error(`expected an answer, got ${o.stage}:${o.code}`); return o; };
const regenOf = (o: ReturnType<typeof answerOf>) => (o.llmCalls.find((c) => c.purpose === "answer" && (c.retrieval as { attempt?: number })?.attempt === 1)!.retrieval as { regeneration?: { reasons: string[]; outcome: string } }).regeneration;

// ---- real rows and sentences ----
const FEE_ROW = "Pet fee | $75 per stay for the first pet, $35 for a second dog (Oak Street only)";
const RIVERSIDE_ROW = "Riverside Duplex A | Yes – dogs only | Max 1 dog, any size";
const BEDS = "Pets are not allowed on beds or sofas";
const ALONE = "Pets may not be left alone for more than 4 hours, and must be crated when alone if they bark";
const LEASH = "At Bellview Tower, pets must be on a leash in all common areas and use the service elevator";
const BELLVIEW_ROW = "Bellview Tower 1207 offline | Internet is building-provided: call the building's front desk, not the provider. | 15 minutes";
const HARBOR_ROW = "The Harbor Loft | 112 River Street, Unit 4B | Smart lock (keypad) | 4:00 PM";
const R4 = "If nothing is reported within 4 hours, the deposit is released";
const R6_ROW = "Deposit hold released (no damage) | Released within 3 days of check-out; the guest's bank can take 5–10 business days to show it";
const W4 = "Still not fixed after 2 hours | Offer the guest a $25 credit per day without Wi-Fi (Guest Experience Lead approves the credit) and book a technician through the Maintenance Coordinator (SOP 10). | —";
const W6 = "Wi-Fi down more than 2 hours (SOP 04) | — | $25 per day";
const ONE_CAR = "Only one car is allowed per booking";
const SECOND_CAR = "A second car must use the public lot across the street ($12/day)";
const FIXED = "Cleanliness issue fixed within 3 hours | Free late check-out (1:30 PM) if the calendar allows | Any money";
const NOT_FIXED = "Cleanliness issue not fixed within 3 hours | 10% of one night | More than 10% of one night";
const GEL = "the Guest Experience Lead decides whether to cancel the booking";
const OM = "only the Operations Manager can cancel";
const VA = "The VA never cancels on their own";

// ===================================================================================================================
describe("Priority 1: property scope tells a rule ABOUT a property from an incidental mention", () => {
  const Q_RIVERSIDE = "A direct booking at Riverside Duplex A includes one dog. What deposit and pet fee apply, what are the size and number limits, and what pet rules do I send?";
  it("CPX-003: the pet-fee claim survives although its quote names Oak Street in an exception clause (a later cell / parenthesis is not its subject)", () => {
    expect(propertyScopeConflict(Q_RIVERSIDE, "Pet fee: $75 per stay for the first pet.", ["| Fee | Amount |", FEE_ROW], scope)).toBe(false);
    expect(propertyScopeConflict(Q_RIVERSIDE, "Pet fee: $75 per stay for the first pet, $35 for a second dog (Oak Street only).", [FEE_ROW], scope)).toBe(false);
  });
  it("CPX-003 end to end: the deposit, pet fee, limits and pet rules all verify for Riverside Duplex A; only the Bellview-specific rule is dropped", () => {
    const r = verifyStage1({ propertyScope: scope, question: Q_RIVERSIDE, nameMasks, context: ctx("SOP05#2", "SOP08#4", "SOP08#2", "SOP08#6"),
      output: out({ asks: [ask("a1", "what deposit and pet fee apply")], claims: [
        claim({ id: "c1", handle: "S2", text: "Pet fee: $75 per stay for the first pet.", quote_fragments: [FEE_ROW] }),
        claim({ id: "c2", handle: "S3", text: "Riverside Duplex A: Yes – dogs only. Max 1 dog, any size.", quote_fragments: [RIVERSIDE_ROW] }),
        claim({ id: "c3", handle: "S4", text: "Pets are not allowed on beds or sofas.", quote_fragments: [BEDS] }),
        claim({ id: "c4", handle: "S4", text: "Pets may not be left alone for more than 4 hours.", quote_fragments: [ALONE] }),
        claim({ id: "c5", handle: "S4", text: "Pets must be on a leash in all common areas and use the service elevator.", quote_fragments: [LEASH] })] }) });
    expect(r.claims.map((c) => c.id)).toEqual(["c1", "c2", "c3", "c4"]);
    expect(r.dropped.find((d) => d.id === "c5")?.failed).toContain("d6:property_scope");        // a Bellview rule for a Riverside Duplex A question
  });
  it("NUM-001: a comparison question keeps the other properties' rows", () => {
    const Q = "What time is standard check-in at Bellview Tower 1207 compared with the other properties, and what is check-out?";
    expect(isComparisonQuestion(Q)).toBe(true);
    expect(propertyScopeConflict(Q, "The Harbor Loft check-in is 4:00 PM.", [HARBOR_ROW], scope)).toBe(false);
    const r = verifyStage1({ propertyScope: scope, question: Q, nameMasks, context: ctx("SOP01#2"),
      output: out({ asks: [ask("a1", "standard check-in at Bellview Tower 1207")], claims: [claim({ id: "c1", handle: "S1", text: "The Harbor Loft check-in is 4:00 PM.", quote_fragments: ["| Property | Address (fictional) | Entry type | Standard check-in |", HARBOR_ROW] })] }) });
    expect(r.claims).toHaveLength(1);
  });
  it("comparison and enumeration cues are recognised, and ordinary single-property questions are not", () => {
    for (const q of ["Which properties allow cats?", "How does Oak Street differ from Bellview?", "Bellview versus Riverside parking", "What do the other properties charge?", "Compare the deposits at each property"]) expect(isComparisonQuestion(q), q).toBe(true);
    for (const q of ["How many cars can a guest bring to Bellview Tower 1207?", "At Riverside Duplex A the Wi-Fi is down", "What is the pet fee at Oak Street?"]) expect(isComparisonQuestion(q), q).toBe(false);
  });
  it("exception mentions do not scope a claim: 'only', 'except', 'other than', parentheses; but a plain mention does", () => {
    const m = (t: string) => [...scopedMentions(t, scope)];
    expect(m("A second dog costs $35 (Oak Street only)")).toEqual([]);
    expect(m("Oak Street only")).toEqual([]);
    expect(m("Pets are allowed everywhere except Oak Street")).toEqual([]);
    expect(m("Fees apply at all properties other than Bellview Tower 1207")).toEqual([]);
    expect(m("At Oak Street Cottage the driveway fits 2 cars")).toEqual(["oak street cottage"]);
  });
  it("CPX-009: a Bellview-only rule is still rejected for Riverside Duplex A, and accepted for Bellview (the row's subject cell names the property)", () => {
    const Q = "At Riverside Duplex A the Wi-Fi is still down 3 hours after the guest restarted the router. What are my next steps?";
    expect(propertyScopeConflict(Q, "Check the outage page.", [BELLVIEW_ROW], scope)).toBe(true);
    expect(propertyScopeConflict(Q, "Bellview Tower 1207 offline: call the building's front desk, not the provider.", [], scope)).toBe(true);
    expect(propertyScopeConflict("At Bellview Tower 1207 the Wi-Fi is down", "Call the building's front desk.", [BELLVIEW_ROW], scope)).toBe(false);
  });
  it("a sibling property is still a different property, and a claim that names no property is never scoped", () => {
    expect(propertyScopeConflict("At Riverside Duplex A the lot is full", "Riverside Duplex B uses spaces 3 and 4.", [], scope)).toBe(true);
    expect(propertyScopeConflict("At Riverside Duplex A the lot is full", "Never tell the guest to call towing themselves.", ["Never tell the guest to call towing themselves"], scope)).toBe(false);
  });
});

// ===================================================================================================================
describe("Priority 2: numerical conflicts are ambiguities, genuine reconciliations are not", () => {
  it("quantities are compared by dimension after unit conversion", () => {
    expect([...quantityByDimension("within 24 hours").get("time")!]).toEqual([1440]);
    expect([...quantityByDimension("within 1 day").get("time")!]).toEqual([1440]);
    expect([...quantityByDimension("4 hours and 3 days").get("time")!].sort((a, b) => a - b)).toEqual([240, 4320]);
    expect(quantityByDimension("nights 2").size).toBe(0);
  });
  it("G15: 4 hours (SOP05 §4) versus 3 days (SOP05 §6) for the same event is a numerical conflict", () => {
    expect(quantityConflict(`${R4}.`, `| What | Timeline | | ${R6_ROW} |`)).toBe("time");
  });
  it("different numbers alone are NOT a conflict: same value in other units, no shared event, a sequence, other dimensions, or property-specific values", () => {
    expect(quantityConflict("The deposit is released within 24 hours.", "The deposit hold is released within 1 day.")).toBeNull();                                // same value
    expect(quantityConflict("The deposit is released within 4 hours.", "Door codes are sent 3 days before arrival.")).toBeNull();                              // different events
    expect(quantityConflict("Reply within 4 hours.", "The deposit hold is released within 3 days of check-out.")).toBeNull();                                  // one shared word
    expect(quantityConflict("If nothing is reported, the deposit is released after 4 hours.", "Then the deposit hold is released within 3 days.")).toBeNull();     // sequence cues
    expect(quantityConflict("The deposit is released within 4 hours.", "A deposit of $300 is held for the stay.")).toBeNull();                                  // no common dimension
    expect(quantityConflict("At Oak Street Cottage the cleaner needs 3 hours.", "At the Harbor Loft the cleaner needs 2.5 hours.", scope)).toBeNull();          // property-specific
  });
  it("genuinely complementary statements are not flagged: the same credit stated in two SOPs, and two unrelated fees", () => {
    const a = verifyModelOutput({ output: out({ asks: [ask("a1", "credit for no Wi-Fi")], claims: [
      claim({ id: "c1", handle: "S1", text: "Offer a $25 credit per day without Wi-Fi.", quote_fragments: [W4] }),
      claim({ id: "c2", handle: "S2", text: "Wi-Fi down more than 2 hours: $25 per day.", quote_fragments: [W6] })] }),
      question: "What credit does a guest get when the Wi-Fi is down?", context: ctx("SOP04#4", "SOP06#4"), nameMasks }).answer;
    expect(findConflictCandidates(a, ctx("SOP04#4", "SOP06#4"), 4, scope).filter((c) => c.kind === "quantity")).toEqual([]);
    const garage = quantityConflict("Cost: $18 per 24 hours, paid by the guest at the garage machine.", "A second car must use the public lot across the street ($12/day).", scope);
    expect(garage).toBeNull();
  });
  const claims = [
    claim({ id: "c1", handle: "S1", text: "The deposit is released if nothing is reported within 4 hours.", quote_fragments: [R4] }),
    claim({ id: "c2", handle: "S2", text: "Deposit hold released (no damage): within 3 days of check-out.", quote_fragments: [R6_ROW] })];
  const Q15 = "When does a guest get their deposit back?";
  const rel = (type: "complementary" | "ambiguity" | "contradiction"): ModelOutput["relationships"][number] => ({ ask_id: "a1", type, sources: [
    { handle: "S1", quote_fragments: [R4] }, { handle: "S2", quote_fragments: [R6_ROW] }] });
  const verify = (relationships: ModelOutput["relationships"]) => verifyModelOutput({ output: out({ asks: [ask("a1", Q15)], claims, relationships }), question: Q15, context: ctx("SOP05#4", "SOP05#6"), nameMasks });

  it("G15: a relationship typed `complementary` over those two quotes is shown as an AMBIGUITY with the escalation recommendation, both quotes and both citations", () => {
    const r = verify([rel("complementary")]);
    expect(r.answer.relationships).toHaveLength(1);
    expect(r.answer.relationships[0]).toMatchObject({ type: "ambiguity", owners: ["Finance & Guest Experience Lead"],
      recommendation: "Recommended: escalate to the SOP owners (Finance & Guest Experience Lead) before acting." });
    expect(r.answer.relationships[0].sources.map((s) => s.section_key).sort()).toEqual(["SOP05#4", "SOP05#6"]);
    expect(r.answer.relationships[0].sources.find((s) => s.section_key === "SOP05#6")!.quote_fragments.join(" ")).toContain("3 days");
    expect(r.answer.relationships[0].sources.find((s) => s.section_key === "SOP05#4")!.quote_fragments.join(" ")).toContain("4 hours");
    expect(r.dropped.some((d) => d.item === "relationship" && d.failed.includes("retyped_complementary_to_ambiguity"))).toBe(true);
  });
  it("no timeline is chosen or reconciled: neither value is dropped and the recommendation never names a winner", () => {
    const r = verify([rel("complementary")]);
    const shown = JSON.stringify(r.answer.relationships);
    expect(shown).toContain("4 hours"); expect(shown).toContain("3 days");
    expect(r.answer.relationships[0].recommendation).not.toMatch(/overrides|takes precedence|prevails|newer/i);
  });
  it("a relationship the model already typed ambiguity/contradiction keeps its type; a genuinely complementary pair keeps `complementary`", () => {
    expect(verify([rel("ambiguity")]).answer.relationships[0].type).toBe("ambiguity");
    expect(verify([rel("contradiction")]).answer.relationships[0].type).toBe("contradiction");
    const credit = verifyModelOutput({ output: out({ asks: [ask("a1", "credit for no Wi-Fi")], relationships: [{ ask_id: "a1", type: "complementary", sources: [
      { handle: "S1", quote_fragments: [W4] }, { handle: "S2", quote_fragments: [W6] }] }] }),
      question: "What credit does a guest get when the Wi-Fi is down?", context: ctx("SOP04#4", "SOP06#4"), nameMasks });
    expect(credit.answer.relationships[0]?.type).toBe("complementary");
    expect(credit.answer.relationships[0]?.recommendation).toBeNull();
  });
  it("two claims with conflicting timelines and NO relationship are a probe candidate; an existing relationship removes it", () => {
    const context = ctx("SOP05#4", "SOP05#6");
    const bare = verifyModelOutput({ output: out({ asks: [ask("a1", Q15)], claims }), question: Q15, context, nameMasks }).answer;
    const found = findConflictCandidates(bare, context, 4, scope);
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ kind: "quantity", dimension: "time", claimHandle: "S1", otherHandle: "S2" });
    const fb = conflictFeedback(found).join("\n");
    expect(fb).toContain("different time values");
    expect(fb).toContain("report an ambiguity relationship quoting both");
    expect(fb).not.toMatch(/overrides|takes precedence|is correct|newer/i);
    expect(findConflictCandidates(verify([rel("ambiguity")]).answer, context, 4, scope)).toEqual([]);
  });
  it("G15 through the pipeline: no relationship in attempt 1 triggers ONE probe regeneration; an ambiguity in attempt 2 replaces it", async () => {
    const model = seqModel(out({ asks: [ask("a1", Q15)], claims }), out({ asks: [ask("a1", Q15)], claims, relationships: [rel("ambiguity")] }));
    const o = answerOf(await run(Q15, ["SOP05#4", "SOP05#6"], model));
    expect(model.generate).toHaveBeenCalledTimes(2);
    expect((model.generate.mock.calls[1][0] as { user: string }).user).toContain("different time values");
    expect(regenOf(o)).toMatchObject({ reasons: ["possible_conflict"], outcome: "replaced" });
    expect(o.answer.relationships[0]).toMatchObject({ type: "ambiguity" });
    expect(o.answer.status).toBe("answered");
  });
  it("a probe regeneration that still reports no conflict never replaces the first answer", async () => {
    const model = seqModel(out({ asks: [ask("a1", Q15)], claims }), out({ asks: [ask("a1", Q15)], claims }));
    const o = answerOf(await run(Q15, ["SOP05#4", "SOP05#6"], model));
    expect(model.generate).toHaveBeenCalledTimes(2);
    expect(regenOf(o)).toMatchObject({ outcome: "kept_first" });
    expect(o.answer.claims.map((c) => c.id)).toEqual(["c1", "c2"]);
  });
  it("G15 through the pipeline when the model types it complementary: shown as an ambiguity, no second attempt needed", async () => {
    const model = seqModel(out({ asks: [ask("a1", Q15)], claims, relationships: [rel("complementary")] }));
    const o = answerOf(await run(Q15, ["SOP05#4", "SOP05#6"], model));
    expect(model.generate).toHaveBeenCalledTimes(1);
    expect(o.answer.relationships[0]).toMatchObject({ type: "ambiguity", recommendation: expect.stringContaining("escalate to the SOP owners") });
  });
});

// ===================================================================================================================
describe("Priority 3: the neighbouring limit, alternative or opposite case is offered to the model, not forced", () => {
  const Q03 = "How many cars can a guest bring to Bellview Tower 1207?";
  const one = () => claim({ id: "c1", handle: "S1", text: "Only one car is allowed per booking.", quote_fragments: [ONE_CAR] });
  const two = () => claim({ id: "c2", handle: "S1", text: "A second car must use the public lot across the street ($12/day).", quote_fragments: [SECOND_CAR] });

  it("sentences are split on sentence ends, not on abbreviations inside a sentence", () => {
    expect(sentencesOf("- Only one **car** is allowed per booking. A second car must use the public lot ($12/day).")).toEqual(["Only one car is allowed per booking.", "A second car must use the public lot ($12/day)."]);
  });
  it("G03: a claim that quotes only the first sentence gets the second-car sentence as a continuation candidate", () => {
    const context = ctx("SOP03#3.3");
    const a = verifyModelOutput({ output: out({ asks: [ask("a1", "How many cars")], claims: [one()] }), question: Q03, context, nameMasks }).answer;
    const found = findOmissionCandidates(a, context);
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ kind: "continuation", claimId: "c1", handle: "S1" });
    expect(found[0].text).toContain("A second car must use the public lot across the street ($12/day)");
    expect(omissionFeedback(found)[0]).toContain("If that continuation states a limit, alternative, amount, exception or condition that the ask needs");
    expect(omissionFeedback(found)[0]).toContain("otherwise ignore this note");
  });
  it("no candidate when the answer already quotes the continuation, for a one-sentence line, or for a neighbour with no quantity or limiting word", () => {
    const context = ctx("SOP03#3.3");
    const both = verifyModelOutput({ output: out({ asks: [ask("a1", "How many cars")], claims: [one(), two()] }), question: Q03, context, nameMasks }).answer;
    expect(findOmissionCandidates(both, context)).toEqual([]);
    const code = verifyModelOutput({ output: out({ asks: [ask("a1", "door code")], claims: [claim({ id: "c1", handle: "S1", text: "Door codes are never sent earlier than 12:00 PM on the arrival day.",
      quote_fragments: ["Never send door codes earlier than 12:00 PM on the arrival day"] })] }), question: "When can I send a door code?", context: ctx("SOP01#3"), nameMasks }).answer;
    expect(findOmissionCandidates(code, ctx("SOP01#3"))).toEqual([]);              // "If a guest asks early, reply with template A3." has no quantity or limiting word
  });
  it("CPX-013: a claim quoting the 'fixed within 3 hours' row gets the 'not fixed within 3 hours' row as a complement candidate", () => {
    const context = ctx("SOP06#4");
    const a = verifyModelOutput({ output: out({ asks: [ask("a1", "compensation can I offer on my own")], claims: [claim({ id: "c1", handle: "S1",
      text: "Fixed within 3 hours: free late check-out (1:30 PM) if the calendar allows.", quote_fragments: [FIXED] })] }),
      question: "A guest reports a dirty bathroom. What compensation can I offer on my own?", context, nameMasks }).answer;
    const found = findOmissionCandidates(a, context);
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ kind: "complement", claimId: "c1" });
    expect(found[0].text).toContain("not fixed within 3 hours");
    expect(found[0].text).toContain("10% of one night");
  });
  it("rows that differ by more than a negation (Standard / Very early check-in) are not complements", () => {
    const context = ctx("SOP02#4.1");
    const a = verifyModelOutput({ output: out({ asks: [ask("a1", "early check-in")], claims: [claim({ id: "c1", handle: "S1", text: "Standard early check-in costs $35 at 1:00 PM.",
      quote_fragments: ["Standard early check-in | 1:00 PM | $35 | Property empty the night before or cleaner confirms it will be ready by 12:30 PM"] })] }),
      question: "What does standard early check-in cost?", context, nameMasks }).answer;
    expect(findOmissionCandidates(a, context)).toEqual([]);
  });
  it("G03 through the pipeline: the probe regeneration adds the second-car rule and replaces the first answer", async () => {
    const model = seqModel(out({ asks: [ask("a1", "How many cars")], claims: [one()] }), out({ asks: [ask("a1", "How many cars")], claims: [one(), two()] }));
    const o = answerOf(await run(Q03, ["SOP03#3.3"], model));
    expect(model.generate).toHaveBeenCalledTimes(2);
    expect((model.generate.mock.calls[1][0] as { user: string }).user).toContain("A second car must use the public lot across the street ($12/day).");
    expect(regenOf(o)).toMatchObject({ reasons: ["possible_omission"], outcome: "replaced" });
    expect(o.answer.claims.map((c) => c.text)).toEqual(["Only one car is allowed per booking.", "A second car must use the public lot across the street ($12/day)."]);
  });
  it("G03: when the model decides the continuation is not needed, the first answer stands (no unrelated detail is forced in)", async () => {
    const model = seqModel(out({ asks: [ask("a1", "How many cars")], claims: [one()] }), out({ asks: [ask("a1", "How many cars")], claims: [one()] }));
    const o = answerOf(await run(Q03, ["SOP03#3.3"], model));
    expect(model.generate).toHaveBeenCalledTimes(2);
    expect(regenOf(o)).toMatchObject({ reasons: ["possible_omission"], outcome: "kept_first" });
    expect(o.answer.claims.map((c) => c.id)).toEqual(["c1"]);
  });
  it("CPX-013 through the pipeline: the regeneration adds the 10% row, quoted with the table header from the source", async () => {
    const Q = "A guest reports a dirty bathroom. What compensation can I offer on my own?";
    const first = claim({ id: "c1", handle: "S1", text: "Fixed within 3 hours: free late check-out (1:30 PM) if the calendar allows.", quote_fragments: [FIXED] });
    const second = claim({ id: "c2", handle: "S1", text: "Not fixed within 3 hours: 10% of one night.", quote_fragments: [NOT_FIXED] });
    const model = seqModel(out({ asks: [ask("a1", "What compensation can I offer on my own?")], claims: [first] }), out({ asks: [ask("a1", "What compensation can I offer on my own?")], claims: [first, second] }));
    const o = answerOf(await run(Q, ["SOP06#4"], model));
    expect(regenOf(o)).toMatchObject({ reasons: ["possible_omission"], outcome: "replaced" });
    expect(o.answer.claims.map((c) => c.id)).toEqual(["c1", "c2"]);
    expect(o.answer.claims[1].quote_fragments[0]).toBe("| Situation | VA can approve | Needs Lead approval |");
    expect(o.answer.claims[1].text).toContain("10% of one night");
  });
  it("NUM-006 (reviewed, not changed): the approval rule lives in another section, so it is not offered as a neighbour of the deduction row", () => {
    const context = ctx("SOP05#5.1");
    const a = verifyModelOutput({ output: out({ asks: [ask("a1", "deduct for extra cleaning")], claims: [claim({ id: "c1", handle: "S1", text: "Extra cleaning (excessive mess, beyond normal use) is $50–$150 depending on hours.",
      quote_fragments: ["Extra cleaning (excessive mess, beyond normal use) | $50–$150 depending on hours (cleaner logs the hours)"] })] }), question: "What can I deduct from the deposit for extra cleaning after a messy stay?", context, nameMasks }).answer;
    expect(findOmissionCandidates(a, context)).toEqual([]);
  });
});

// ===================================================================================================================
describe("Priority 4: a conflict is presented as a conflict, with each side's restriction and both owners", () => {
  const Q = "Who is allowed to cancel a guest's booking?";
  const rel = (): ModelOutput["relationships"][number] => ({ ask_id: "a1", type: "contradiction", sources: [{ handle: "S1", quote_fragments: [OM] }, { handle: "S2", quote_fragments: [GEL] }] });
  const verify = (claims: ModelOutput["claims"], relationships = [rel()]) => verifyModelOutput({ output: out({ asks: [ask("a1", Q)], claims, relationships }), question: Q, context: ctx("SOP07#3", "SOP05#3"), nameMasks });
  const om = claim({ id: "c1", handle: "S1", kind: "authority", actor: "Operations Manager", text: "Only the Operations Manager can cancel.", quote_fragments: [OM] });
  const gel = claim({ id: "c2", handle: "S2", kind: "authority", actor: "Guest Experience Lead", text: "The Guest Experience Lead decides whether to cancel the booking.", quote_fragments: [GEL] });
  const va = claim({ id: "c3", handle: "S2", text: "The VA never cancels on their own.", quote_fragments: [VA] });

  it("the SOP05 side of the conflict carries the restriction that follows it in the same line (verbatim, in line order); the other side is unchanged", () => {
    const r = verify([]);
    const sides = Object.fromEntries(r.answer.relationships[0].sources.map((s) => [s.section_key, s.quote_fragments]));
    expect(sides["SOP05#3"]).toEqual([GEL, "The VA never cancels on their own."]);
    expect(sides["SOP07#3"]).toEqual([OM]);
    expect(restrictionContinuations(section("SOP05#3").s as never, [GEL]).length).toBeLessThanOrEqual(1);
  });
  it("the claims that merely restate a side are shown once, in the conflict (no side is presented as the answer first); the status stays answered", () => {
    const r = verify([om, gel, va]);
    expect(r.answer.claims).toEqual([]);
    expect(r.answer.relationships).toHaveLength(1);
    expect(r.answer.status).toBe("answered");
    expect(r.dropped.filter((d) => d.item === "claim_superseded").map((d) => d.id).sort()).toEqual(["c1", "c2", "c3"]);
  });
  it("a claim with a DIFFERENT quote (not inside a side's quote) stays", () => {
    const hold = claim({ id: "c4", handle: "S2", text: "A failed deposit hold is checked 24 hours before check-in.", quote_fragments: ["If the hold still fails 24 hours before check-in"] });
    const r = verify([om, hold]);
    expect(r.answer.claims.map((c) => c.id)).toEqual(["c4"]);
  });
  it("claims about a DIFFERENT ask, or restating sides of a complementary relationship, are not suppressed", () => {
    const other = claim({ id: "c5", ask_id: "a2", handle: "S1", text: "Only the Operations Manager can cancel.", quote_fragments: [OM] });
    const r = verifyModelOutput({ output: out({ asks: [ask("a1", Q), ask("a2", "who can cancel")], claims: [other], relationships: [rel()] }), question: `${Q} who can cancel`, context: ctx("SOP07#3", "SOP05#3"), nameMasks });
    expect(r.answer.claims.map((c) => c.id)).toEqual(["c5"]);
    const comp = verifyModelOutput({ output: out({ asks: [ask("a1", Q)], claims: [om], relationships: [{ ...rel(), type: "complementary" }] }), question: Q, context: ctx("SOP07#3", "SOP05#3"), nameMasks });
    expect(comp.answer.claims.map((c) => c.id)).toEqual(["c1"]);
  });
  it("the restriction is never added to a complementary relationship, and not when it would not verify", () => {
    const comp = verifyModelOutput({ output: out({ asks: [ask("a1", Q)], relationships: [{ ...rel(), type: "complementary" }] }), question: Q, context: ctx("SOP07#3", "SOP05#3"), nameMasks });
    expect(comp.answer.relationships[0].sources.find((s) => s.section_key === "SOP05#3")!.quote_fragments).toEqual([GEL]);
  });
  it("both owners are named for escalation and nothing says which SOP prevails (G14 end to end through the pipeline)", async () => {
    const a1 = out({ asks: [ask("a1", Q)], claims: [om] });
    const a2 = out({ asks: [ask("a1", Q)], claims: [om, gel, va], relationships: [rel()] });
    const model = seqModel(a1, a2);
    const o = answerOf(await run(Q, ["SOP07#3", "SOP05#3"], model));
    expect(o.answer.claims).toEqual([]);
    const r = o.answer.relationships[0];
    expect(r.type).toBe("contradiction");
    expect(r.owners).toEqual(["Operations Manager", "Finance & Guest Experience Lead"]);
    expect(r.recommendation).toBe("Recommended: escalate to the SOP owners (Operations Manager, Finance & Guest Experience Lead) before acting.");
    expect(r.sources.find((s) => s.section_key === "SOP05#3")!.quote_fragments).toContain("The VA never cancels on their own.");
    expect(JSON.stringify(o.answer)).not.toMatch(/overrides|takes precedence|prevails/i);
  });
});
