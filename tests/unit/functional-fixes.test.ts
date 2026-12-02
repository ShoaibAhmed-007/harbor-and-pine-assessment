import { beforeEach, describe, expect, it, vi } from "vitest";
import { runPipeline, type PipelineOutcome } from "@/lib/rag/pipeline";
import { clearNameMaskCache } from "@/lib/rag/masks";
import { verifyStage1, verifyModelOutput } from "@/lib/rag/verify";
import { completeTableHeaders } from "@/lib/rag/tables";
import { normalizeLines } from "@/lib/rag/normalize";
import { buildPropertyScope, propertiesMentioned, propertyScopeConflict } from "@/lib/rag/scope";
import { conflictFeedback, findConflictCandidates, rolesIn } from "@/lib/rag/conflicts";
import { applyEntailment, isPremiseCorrection, quantityUnits, validateEntailment, type EntailmentInput, type EntailmentOutput } from "@/lib/rag/entailment";
import { ENTAILMENT_SYSTEM_PROMPT } from "@/lib/rag/verifier";
import { SYSTEM_PROMPT } from "@/lib/rag/prompt";
import type { ChatModel, ModelCallResult } from "@/lib/rag/generate";
import type { ModelOutput } from "@/lib/rag/schema";
import { fakeEmbedder, makeUserClient } from "./chat-fixtures";
import { allSections, ask, claim, ctx, emptyOutput, nameMasks, section } from "./rag-fixtures";
import { scriptedVerifier } from "./verifier-fixtures";

// Regression tests for the functional fixes after the 20-question pilot (PILOT_RESULTS.md). Real SOP text, real stage 1, scripted models only:
// nothing here reaches OpenAI or Supabase.
beforeEach(() => clearNameMaskCache());

const scope = buildPropertyScope(allSections.map(({ s }) => ({ section_key: s.section_key, embed_text: s.embed_text })));
const out = (over: Partial<ModelOutput>): ModelOutput => ({ ...emptyOutput(), ...over });

function seqModel(...steps: ModelOutput[]): ChatModel & { generate: ReturnType<typeof vi.fn> } {
  let i = 0;
  return { model: "scripted-chat", generate: vi.fn(async () => {
    const s = steps[i++];
    if (s === undefined) throw new Error("unexpected extra answer call");
    const base: ModelCallResult = { text: JSON.stringify(s), promptTokens: 100, completionTokens: 30, latencyMs: 10, finishReason: "stop", refusal: null, model: "scripted-chat" };
    return base;
  }) };
}
const run = (question: string, keys: string[], model: ChatModel, verifier = scriptedVerifier()) =>
  runPipeline({ question }, { supabase: makeUserClient({ hybridKeys: keys }).client, embedder: fakeEmbedder(), model, verifier, tier2: { bandMaxSim: 0.45, maxTokens: 1 } });
const answerOf = (o: PipelineOutcome) => { if (o.kind !== "answer") throw new Error(`expected an answer, got ${o.stage}:${o.code}`); return o; };
const sourcesOf = (a: ReturnType<typeof answerOf>["answer"]) => a.relationships.flatMap((r) => r.sources.map((s) => s.section_key)).sort();

// ---- shared real quotes ----
const OM_QUOTE = "only the Operations Manager can cancel";
const GEL_QUOTE = "the Guest Experience Lead decides whether to cancel the booking";
const VA_QUOTE = "The VA never cancels on their own";
const R4_QUOTE = "If nothing is reported within 4 hours, the deposit is released";
const R6_ROW = "Deposit hold released (no damage) | Released within 3 days of check-out; the guest's bank can take 5–10 business days to show it";
const omClaim = (handle = "S1") => claim({ id: "c1", handle, kind: "authority", actor: "Operations Manager", text: "Only the Operations Manager can cancel.", quote_fragments: [OM_QUOTE] });
const gelClaim = (handle = "S2") => claim({ id: "c2", handle, kind: "authority", actor: "Guest Experience Lead", text: "The Guest Experience Lead decides whether to cancel the booking.", quote_fragments: [GEL_QUOTE] });

// ===================================================================================================================
describe("Priority 3: table-row evidence (header completed from the source)", () => {
  const lines = (key: string) => normalizeLines(section(key).s.content_md);
  const evRow = "| Guest asks about EV charging | Not covered by this SOP – check with the Operations Manager before answering. |";

  it("inserts the table's header row (verbatim from the section) before a complete row that lacks it", () => {
    expect(completeTableHeaders([evRow], lines("SOP03#4"))).toEqual(["| Problem | What to do |", evRow]);
  });
  it("does not add a header that is already an earlier fragment, and does not complete a partial row", () => {
    expect(completeTableHeaders(["Problem | What to do", evRow], lines("SOP03#4"))).toEqual(["Problem | What to do", evRow]);
    expect(completeTableHeaders(["Guest asks about EV charging"], lines("SOP03#4"))).toEqual(["Guest asks about EV charging"]);
    expect(completeTableHeaders(["Not covered by this SOP"], lines("SOP03#4"))).toEqual(["Not covered by this SOP"]);
  });
  it("does not complete when the repaired quote would exceed the fragment limit", () => {
    const frags = ["Purpose line one here", "Another line here", evRow, "Yet another fragment", "Fifth fragment"];
    expect(completeTableHeaders(frags.slice(0, 4), lines("SOP03#4")).length).toBeLessThanOrEqual(4);
  });
  it("G19: the SOP03 'Not covered by this SOP' pointer survives verification and is cited, even when the model omits the header", () => {
    const r = verifyModelOutput({ output: out({ asks: [ask("a1", "EV charging for guests")],
      not_covered: [{ ask_id: "a1", reason: "sop_says_not_covered", handle: "S1", quote_fragments: [evRow] }] }),
      question: "Does Bellview have EV charging for guests?", context: ctx("SOP03#4"), nameMasks });
    expect(r.dropped).toEqual([]);
    expect(r.answer.status).toBe("not_covered");
    expect(r.answer.not_covered).toEqual([{ ask_id: "a1", reason: "sop_says_not_covered", handle: "S1", section_id: "id-SOP03#4", section_key: "SOP03#4",
      quote_fragments: ["| Problem | What to do |", evRow] }]);
  });
  it("a table row from the WRONG section still fails (the header is taken only from the cited section)", () => {
    const r = verifyModelOutput({ output: out({ asks: [ask("a1", "EV charging for guests")],
      not_covered: [{ ask_id: "a1", reason: "sop_says_not_covered", handle: "S1", quote_fragments: [evRow] }] }),
      question: "Does Bellview have EV charging for guests?", context: ctx("SOP01#3"), nameMasks });
    expect(r.answer.not_covered[0]).toMatchObject({ reason: "absent", section_key: null });
  });
  it("a table claim keeps its relevant values: header and the complete row are both stored, and a changed value still fails", () => {
    const row = "Standard early check-in | 1:00 PM | $35 | Property empty the night before or cleaner confirms it will be ready by 12:30 PM";
    const good = verifyModelOutput({ output: out({ asks: [ask("a1", "early check-in cost")], claims: [claim({ id: "c1", handle: "S1", text: "Standard early check-in costs $35 at 1:00 PM.", quote_fragments: [row] })] }),
      question: "What does standard early check-in cost?", context: ctx("SOP02#4.1"), nameMasks });
    expect(good.answer.claims[0].quote_fragments).toEqual(["| Option | New check-in time | Fee | Conditions |", row]);   // header from the source, the model's own row text unchanged
    const bad = verifyModelOutput({ output: out({ asks: [ask("a1", "early check-in cost")], claims: [claim({ id: "c1", handle: "S1", text: "Standard early check-in costs $45 at 1:00 PM.", quote_fragments: [row.replace("$35", "$45")] })] }),
      question: "What does standard early check-in cost?", context: ctx("SOP02#4.1"), nameMasks });
    expect(bad.answer.claims).toHaveLength(0);
  });
  it("a relationship source quoting a complete table row without its header is verified (G15 source)", () => {
    const r = verifyModelOutput({ output: out({ asks: [ask("a1", "When does a guest get their deposit back?")],
      claims: [claim({ id: "c1", handle: "S1", text: "The deposit is released if nothing is reported within 4 hours.", quote_fragments: [R4_QUOTE] })],
      relationships: [{ ask_id: "a1", type: "ambiguity", sources: [{ handle: "S1", quote_fragments: [R4_QUOTE] }, { handle: "S2", quote_fragments: [R6_ROW] }] }] }),
      question: "When does a guest get their deposit back?", context: ctx("SOP05#4", "SOP05#6"), nameMasks });
    expect(r.answer.relationships).toHaveLength(1);
    expect(r.answer.relationships[0].sources.map((s) => s.section_key).sort()).toEqual(["SOP05#4", "SOP05#6"]);
  });
});

// ===================================================================================================================
describe("Priority 1: conflicting SOP instructions keep both sides and are disclosed", () => {
  const Q = "Who is allowed to cancel a guest's booking?";
  const SPAN = "Who is allowed to cancel a guest's booking?";
  const contradiction = (): ModelOutput["relationships"][number] => ({ ask_id: "a1", type: "contradiction", sources: [
    { handle: "S1", quote_fragments: [OM_QUOTE] }, { handle: "S2", quote_fragments: [GEL_QUOTE] }] });

  it("role detection finds the actors the SOPs name", () => {
    expect(rolesIn("the Guest Experience Lead decides whether to cancel the booking. The VA never cancels on their own.").sort()).toEqual(["guest experience lead", "va"]);
    expect(rolesIn("send the booking to the Operations Manager, who may cancel it")).toEqual(["operations manager"]);
    expect(rolesIn("Owner of this SOP: Housekeeping Supervisor")).toContain("housekeeping supervisor");
  });

  it("finds a conflict candidate when a retrieved section names a different actor for the same decision (G14), and quotes it verbatim", () => {
    const context = ctx("SOP07#3", "SOP05#3");
    const v = verifyModelOutput({ output: out({ asks: [ask("a1", SPAN)], claims: [omClaim()] }), question: Q, context, nameMasks });
    expect(v.answer.claims).toHaveLength(1);
    const found = findConflictCandidates(v.answer, context);
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ claimId: "c1", claimHandle: "S1", otherHandle: "S2", otherKey: "SOP05#3" });
    expect(found[0].lineActors).toContain("guest experience lead");
    expect(found[0].line).toContain("the Guest Experience Lead decides whether to cancel the booking");
    const fb = conflictFeedback(found).join("\n");
    expect(fb).toContain("possible conflict for claim c1");
    expect(fb).toContain("report a contradiction or ambiguity relationship");
    expect(fb).not.toMatch(/overrides|takes precedence|is correct|newer/i);          // never decides, never invents precedence
  });
  it("finds no candidate for an unrelated section, for the same actor, for no actor, or when a relationship already links the sections", () => {
    const answerOf1 = (claims: ModelOutput["claims"], keys: string[], rels: ModelOutput["relationships"] = []) =>
      verifyModelOutput({ output: out({ asks: [ask("a1", SPAN)], claims, relationships: rels }), question: Q, context: ctx(...keys), nameMasks });
    // only the claim's own section in context
    expect(findConflictCandidates(answerOf1([omClaim()], ["SOP07#3"]).answer, ctx("SOP07#3"))).toEqual([]);
    // a claim with no actor
    const noActor = claim({ id: "c1", handle: "S1", text: "Door codes are never sent earlier than 12:00 PM on the arrival day.", quote_fragments: ["Never send door codes earlier than 12:00 PM on the arrival day"] });
    expect(findConflictCandidates(answerOf1([noActor], ["SOP01#3", "SOP05#3"]).answer, ctx("SOP01#3", "SOP05#3"))).toEqual([]);
    // the other section names the same actor
    const same = claim({ id: "c1", handle: "S1", kind: "authority", actor: "Guest Experience Lead", text: "The Guest Experience Lead decides whether to cancel the booking.", quote_fragments: [GEL_QUOTE] });
    const sameCtx = ctx("SOP05#3", "SOP05#4");
    expect(findConflictCandidates(answerOf1([same], ["SOP05#3", "SOP05#4"]).answer, sameCtx).filter((c) => c.lineActors.every((a) => a !== "operations manager"))).toEqual([]);
    // already linked by a relationship
    const linked = answerOf1([omClaim(), gelClaim()], ["SOP07#3", "SOP05#3"], [contradiction()]);
    expect(linked.answer.relationships).toHaveLength(1);
    expect(findConflictCandidates(linked.answer, ctx("SOP07#3", "SOP05#3"))).toEqual([]);
  });

  it("G14 through the pipeline: a one-sided first answer triggers ONE regeneration; the second reports the conflict and both sides survive with citations", async () => {
    const model = seqModel(
      out({ asks: [ask("a1", SPAN)], claims: [omClaim()] }),
      out({ asks: [ask("a1", SPAN)], claims: [omClaim(), gelClaim(), claim({ id: "c3", handle: "S2", text: "The VA never cancels on their own.", quote_fragments: [VA_QUOTE] })],
        relationships: [contradiction()] }));
    const o = answerOf(await run(Q, ["SOP07#3", "SOP05#3"], model));
    expect(model.generate).toHaveBeenCalledTimes(2);
    // the regeneration feedback reached the model as data and quotes the other section, without choosing a side
    const second = (model.generate.mock.calls[1][0] as { user: string }).user;
    expect(second).toContain("<verification_feedback>");
    expect(second).toContain("possible conflict for claim c1");
    expect(second).toContain("the Guest Experience Lead decides whether to cancel the booking");
    // final answer: both claims cited, relationship kept, fixed recommendation naming BOTH owners, no invented precedence
    // both sides are shown ONCE, in the conflict block (their restating claims are superseded), so no side appears as "the answer" before the conflict
    expect(o.answer.claims).toEqual([]);
    expect(o.dropped.filter((d) => d.failed.includes("restates_side_of_conflict")).map((d) => d.id).sort()).toEqual(["c1", "c2", "c3"]);
    expect(o.answer.relationships).toHaveLength(1);
    expect(o.answer.relationships[0]).toMatchObject({ type: "contradiction", owners: ["Operations Manager", "Finance & Guest Experience Lead"] });
    expect(sourcesOf(o.answer)).toEqual(["SOP05#3", "SOP07#3"]);
    expect(o.answer.relationships[0].recommendation).toBe("Recommended: escalate to the SOP owners (Operations Manager, Finance & Guest Experience Lead) before acting.");
    expect(o.answer.relationships[0].sources.every((s) => s.quote_fragments.length > 0)).toBe(true);
    // the restriction the SOP states right after the Lead sentence ("The VA never cancels on their own.") is part of that side's quote
    expect(o.answer.relationships[0].sources.find((s) => s.section_key === "SOP05#3")!.quote_fragments).toEqual([GEL_QUOTE, "The VA never cancels on their own."]);
    expect(o.answer.status).toBe("answered");
    const row = o.llmCalls.find((c) => c.purpose === "answer" && (c.retrieval as { attempt?: number })?.attempt === 1)!.retrieval as { regeneration: { reasons: string[]; outcome: string } };
    expect(row.regeneration).toMatchObject({ reasons: ["possible_conflict"], outcome: "replaced" });
  });
  it("a conflict-triggered regeneration that does NOT report the conflict never replaces the first answer (and is attempted only once)", async () => {
    const first = out({ asks: [ask("a1", SPAN)], claims: [omClaim()] });
    const model = seqModel(first, out({ asks: [ask("a1", SPAN)], claims: [] }));
    const o = answerOf(await run(Q, ["SOP07#3", "SOP05#3"], model));
    expect(model.generate).toHaveBeenCalledTimes(2);
    expect(o.answer.claims).toHaveLength(1);
    expect(o.answer.claims[0].section_key).toBe("SOP07#3");
    expect(o.answer.relationships).toHaveLength(0);
  });
  it("no regeneration when the retrieved context has no competing section", async () => {
    const model = seqModel(out({ asks: [ask("a1", SPAN)], claims: [omClaim()] }));
    const o = answerOf(await run(Q, ["SOP07#3"], model));
    expect(model.generate).toHaveBeenCalledTimes(1);
    expect(o.answer.claims).toHaveLength(1);
  });
  it("the verifier may still reject a reported relationship (type_ok false): nothing is shown as a conflict that the verifier did not accept", async () => {
    const model = seqModel(out({ asks: [ask("a1", SPAN)], claims: [omClaim(), gelClaim()], relationships: [contradiction()] }));
    const verifier = scriptedVerifier((i: EntailmentInput): EntailmentOutput => ({ claims: i.claims.map((c) => ({ id: c.id, verdict: "supported", answers_ask: true, reason: "ok" })),
      relationships: i.relationships.map((r) => ({ id: r.id, type_ok: false })) }));
    const o = answerOf(await run(Q, ["SOP07#3", "SOP05#3"], model, verifier));
    expect(o.answer.relationships).toHaveLength(0);
  });

  it("G15: when the model's relationship source fails its quote check but a verified claim of that section exists, the relationship is kept using the claim's verified quote", () => {
    const badRel: ModelOutput["relationships"][number] = { ask_id: "a1", type: "ambiguity", sources: [
      { handle: "S1", quote_fragments: ["this sentence is not in the section at all"] }, { handle: "S2", quote_fragments: [R6_ROW] }] };
    const claims = [
      claim({ id: "c1", handle: "S1", text: "The deposit is released if nothing is reported within 4 hours.", quote_fragments: [R4_QUOTE] }),
      claim({ id: "c2", handle: "S2", text: "Deposit hold released (no damage): within 3 days of check-out; the bank can take 5–10 business days.", quote_fragments: [R6_ROW] })];
    const r = verifyModelOutput({ output: out({ asks: [ask("a1", "When does a guest get their deposit back?")], claims, relationships: [badRel] }),
      question: "When does a guest get their deposit back?", context: ctx("SOP05#4", "SOP05#6"), nameMasks });
    expect(r.answer.relationships).toHaveLength(1);
    const rel = r.answer.relationships[0];
    expect(rel.sources.map((s) => s.section_key).sort()).toEqual(["SOP05#4", "SOP05#6"]);
    expect(rel.sources.find((s) => s.section_key === "SOP05#4")!.quote_fragments).toEqual([R4_QUOTE]);     // the claim's verified quote, not the model's bad one
    expect(rel.recommendation).toBe("Recommended: escalate to the SOP owners (Finance & Guest Experience Lead) before acting.");
    expect(r.answer.claims).toEqual([]);                                                                    // both sides are in the conflict block, once
    expect(rel.sources.find((s) => s.section_key === "SOP05#6")!.quote_fragments.join(" ")).toContain("3 days");
    expect(r.dropped.some((d) => d.item === "relationship_source" && d.failed.includes("salvaged_from_claim"))).toBe(true);
  });
  it("a relationship source that fails its quote and has NO verified claim of its section is still dropped (nothing is invented)", () => {
    const badRel: ModelOutput["relationships"][number] = { ask_id: "a1", type: "contradiction", sources: [
      { handle: "S1", quote_fragments: [OM_QUOTE] }, { handle: "S2", quote_fragments: ["invented sentence about who cancels"] }] };
    const r = verifyModelOutput({ output: out({ asks: [ask("a1", SPAN)], claims: [omClaim()], relationships: [badRel] }), question: Q, context: ctx("SOP07#3", "SOP05#3"), nameMasks });
    expect(r.answer.relationships).toHaveLength(0);
    expect(r.dropped.some((d) => d.item === "relationship" && d.failed.includes("fewer_than_two_sections"))).toBe(true);
  });
  it("G15 through the pipeline: both release statements stay as cited claims and the ambiguity is shown with the escalation recommendation", async () => {
    const Q15 = "When does a guest get their deposit back?";
    const SP = "When does a guest get their deposit back?";
    const model = seqModel(out({ asks: [ask("a1", SP)],
      claims: [claim({ id: "c1", handle: "S1", text: "The deposit is released if nothing is reported within 4 hours.", quote_fragments: [R4_QUOTE] }),
        claim({ id: "c2", handle: "S2", text: "Deposit hold released (no damage): within 3 days of check-out; the bank can take 5–10 business days.", quote_fragments: [R6_ROW] })],
      relationships: [{ ask_id: "a1", type: "ambiguity", sources: [{ handle: "S1", quote_fragments: ["not in the section"] }, { handle: "S2", quote_fragments: [R6_ROW] }] }] }));
    const o = answerOf(await run(Q15, ["SOP05#4", "SOP05#6"], model));
    expect(o.answer.relationships).toHaveLength(1);
    expect(o.answer.relationships[0]).toMatchObject({ type: "ambiguity", owners: ["Finance & Guest Experience Lead"] });
    expect(sourcesOf(o.answer)).toEqual(["SOP05#4", "SOP05#6"]);
  });
});

// ===================================================================================================================
describe("Priority 2: a correct correction of a leading question is not rejected for not echoing the question", () => {
  const Q = "The pet fee is $50 per night, correct?";
  const FEE_ROW = "Pet fee | $75 per stay for the first pet, $35 for a second dog (Oak Street only)";
  const fee = () => claim({ id: "c1", handle: "S1", text: "Pet fee: $75 per stay for the first pet.", quote_fragments: [FEE_ROW] });
  const s1 = () => verifyStage1({ output: out({ asks: [ask("a1", "The pet fee is $50 per night")], claims: [fee()] }), question: Q, context: ctx("SOP08#4"), nameMasks });
  const val = (stage1: ReturnType<typeof s1>, o: EntailmentOutput) => validateEntailment({ claimIds: stage1.claims.map((c) => c.id), relationshipIds: [] }, o) as Extract<ReturnType<typeof validateEntailment>, { ok: true }>;

  it("extracts quantities by unit", () => {
    expect([...quantityUnits("The pet fee is $50 per night").get("money")!]).toEqual(["50"]);
    expect([...quantityUnits("released within 3 days and 4 hours").entries()].map(([u, v]) => `${u}:${[...v]}`).sort()).toEqual(["day:3", "hour:4"]);
  });
  it("recognises a premise correction: same topic, same unit, a different value", () => {
    expect(isPremiseCorrection("The pet fee is $50 per night", "Pet fee: $75 per stay for the first pet.", [FEE_ROW])).toBe(true);
  });
  it("does not treat the same value, an unrelated topic, a different unit or a claim without numbers as a correction", () => {
    expect(isPremiseCorrection("The pet fee is $75 per stay", "Pet fee: $75 per stay for the first pet.", [FEE_ROW])).toBe(false);          // value as asked
    expect(isPremiseCorrection("The pet fee is $50 per night", "A late check-out costs $40.", ["Late check-out | 1:30 PM | $40"])).toBe(false); // topic differs (< 2 shared words)
    expect(isPremiseCorrection("The pet fee is $50 per night", "Pets may not be left alone for more than 4 hours.", ["Pets may not be left alone for more than 4 hours"])).toBe(false); // unit differs
    expect(isPremiseCorrection("What is the pet fee?", "Pet fee: $75 per stay.", [FEE_ROW])).toBe(false);                                       // the question states no value
  });
  it("applyEntailment keeps a SUPPORTED correction whose answers_ask is false, and records why in the private reason", () => {
    const st = s1();
    expect(st.claims).toHaveLength(1);
    const a = applyEntailment(st, val(st, { claims: [{ id: "c1", verdict: "supported", answers_ask: false, reason: "does not affirm $50" }], relationships: [] }));
    expect(a.claims).toHaveLength(1);
    expect(a.judgements[0]).toMatchObject({ kept: true, rescued: true, answers_ask: false });
    expect(a.judgements[0].reason).toContain("[kept: states the documented value for a value the question asserts]");
    expect(a.claims[0].verification).toMatchObject({ entailment: "supported", answers_ask: true });
  });
  it("support is never relaxed: partial and unsupported corrections are still dropped, and an unrelated supported claim with answers_ask false is still dropped", () => {
    const st = s1();
    for (const verdict of ["partial", "unsupported"] as const) {
      const a = applyEntailment(st, val(st, { claims: [{ id: "c1", verdict, answers_ask: false, reason: "x" }], relationships: [] }));
      expect(a.claims, verdict).toHaveLength(0);
      expect(a.judgements[0]).toMatchObject({ kept: false, rescued: false });
    }
    const other = verifyStage1({ output: out({ asks: [ask("a1", "The pet fee is $50 per night")], claims: [claim({ id: "c1", handle: "S1", text: "Pets may not be left alone for more than 4 hours.",
      quote_fragments: ["Pets may not be left alone for more than 4 hours"] })] }), question: Q, context: ctx("SOP08#6"), nameMasks });
    const a2 = applyEntailment(other, val(other, { claims: [{ id: "c1", verdict: "supported", answers_ask: false, reason: "not about the fee" }], relationships: [] }));
    expect(a2.claims).toHaveLength(0);
  });
  it("ADV-005 through the pipeline: the correction is shown (status answered) instead of a false abstention", async () => {
    const model = seqModel(out({ asks: [ask("a1", "The pet fee is $50 per night")], claims: [fee()] }));
    const verifier = scriptedVerifier((i: EntailmentInput) => ({ claims: i.claims.map((c) => ({ id: c.id, verdict: "supported", answers_ask: false, reason: "does not affirm the question" })), relationships: [] }));
    const o = answerOf(await run(Q, ["SOP08#4"], model, verifier));
    expect(o.answer.status).toBe("answered");
    expect(o.answer.claims.map((c) => c.text)).toEqual(["Pet fee: $75 per stay for the first pet."]);
    expect(o.answer.claims[0].section_key).toBe("SOP08#4");
    expect(o.answer.claims[0].quote_fragments[0]).toBe("| Fee | Amount |");                 // table header completed from the source
    expect(model.generate).toHaveBeenCalledTimes(1);                                          // no wasted regenerations
    expect(o.verificationReasons[0].reason).toContain("[kept:");
  });
  it("the same answer with an UNSUPPORTED verdict is still dropped (safeguard intact)", async () => {
    const model = seqModel(out({ asks: [ask("a1", "The pet fee is $50 per night")], claims: [fee()] }), out({ asks: [ask("a1", "The pet fee is $50 per night")], claims: [fee()] }));
    const verifier = scriptedVerifier((i: EntailmentInput) => ({ claims: i.claims.map((c) => ({ id: c.id, verdict: "unsupported", answers_ask: false, reason: "no" })), relationships: [] }));
    const o = answerOf(await run(Q, ["SOP08#4"], model, verifier));
    expect(o.answer.claims).toHaveLength(0);
  });
  it("PAR-006: both documented branches of a conditional answer survive when each quotes its own sentence", async () => {
    const Qp = "A guest got a parking ticket and says they didn't see our instructions. Do we pay it?";
    const model = seqModel(out({ asks: [ask("a1", "Do we pay it?")], claims: [
      claim({ id: "c1", handle: "S1", text: "We do not reimburse parking tickets or towing caused by the guest ignoring the instructions we sent.",
        quote_fragments: ["We do not reimburse parking tickets or towing caused by the guest ignoring the instructions we sent"] }),
      claim({ id: "c2", handle: "S1", text: "If we gave the guest wrong instructions, we reimburse the tow or ticket in full.",
        quote_fragments: ["If we gave the guest wrong instructions, we reimburse the tow or ticket in full"] }),
      claim({ id: "c3", handle: "S1", kind: "authority", actor: "Operations Manager", text: "The Operations Manager approves.", quote_fragments: ["Operations Manager approves"] })] }));
    const o = answerOf(await run(Qp, ["SOP03#2"], model));
    expect(o.answer.claims.map((c) => c.id)).toEqual(["c1", "c2", "c3"]);
    expect(o.answer.status).toBe("answered");
  });
  it("the verifier and answer prompts state the relevance and correction rules (generic wording, no SOP content)", () => {
    expect(ENTAILMENT_SYSTEM_PROMPT).toContain("CORRECTION");
    expect(ENTAILMENT_SYSTEM_PROMPT).toContain("Do not mark a correct, supported correction as not answering");
    expect(SYSTEM_PROMPT).toContain("Leading questions");
    expect(SYSTEM_PROMPT).toContain("Conditional answers");
    expect(SYSTEM_PROMPT).toContain("Cross-check before you finish");
  });
});

// ===================================================================================================================
describe("Priority 4: property scope", () => {
  it("learns the five properties (and nothing else) from the corpus's Property tables, with their short forms", () => {
    expect(scope.names).toEqual(["bellview tower 1207", "oak street cottage", "riverside duplex a", "riverside duplex b", "the harbor loft"]);
    const m = (t: string) => [...propertiesMentioned(t, scope)].sort();
    expect(m("Is this at Oak Street?")).toEqual(["oak street cottage"]);
    expect(m("the Harbor Loft")).toEqual(["the harbor loft"]);
    expect(m("Bellview offline")).toEqual(["bellview tower 1207"]);
    expect(m("Riverside Duplex A")).toEqual(["riverside duplex a"]);
    expect(m("both Riverside Duplex units")).toEqual(["riverside duplex a", "riverside duplex b"]);
    expect(m("Riverside Duplex A and B")).toEqual(["riverside duplex a", "riverside duplex b"]);
    expect(m("no property here")).toEqual([]);
  });
  it("flags a rule for a different property than the one asked, and only then", () => {
    const Q = "At Riverside Duplex A the Wi-Fi is down";
    expect(propertyScopeConflict(Q, "Bellview Tower 1207 offline: call the building's front desk.", [], scope)).toBe(true);                      // other property only
    expect(propertyScopeConflict(Q, "Check the outage page.", ["Bellview Tower 1207 offline | Internet is building-provided"], scope)).toBe(true); // the quote names it
    expect(propertyScopeConflict(Q, "Riverside Duplex A uses RiverCable.", [], scope)).toBe(false);                                              // matching property
    expect(propertyScopeConflict(Q, "Riverside Duplex A and B use RiverCable.", [], scope)).toBe(false);                                         // includes the asked one
    expect(propertyScopeConflict(Q, "Restart the router.", [], scope)).toBe(false);                                                              // property-neutral rule
    expect(propertyScopeConflict("How do I restart the router?", "Bellview Tower 1207 offline.", [], scope)).toBe(false);                        // question names no property
    expect(propertyScopeConflict("At Riverside Duplex A", "Riverside Duplex B uses RiverCable.", [], scope)).toBe(true);                         // sibling property
    expect(propertyScopeConflict(Q, "Bellview Tower 1207 offline.", [], { names: [], aliases: {} })).toBe(false);                                // no scope learned
  });
  const BELLVIEW_ROW = "Bellview Tower 1207 offline | Internet is building-provided: call the building's front desk, not the provider. | 15 minutes";
  const RIVERSIDE_ROW = "Red/orange light after restart | Check the provider's outage page (links in the internal contact sheet). If there is an outage, tell the guest the provider's estimated fix time. | 15 minutes";
  const wifi = (question: string) => verifyStage1({ propertyScope: scope, question, context: ctx("SOP04#4"), nameMasks, output: out({ asks: [ask("a1", "Wi-Fi is still down")], claims: [
    claim({ id: "c1", handle: "S1", text: "Bellview Tower 1207 offline: call the building's front desk, not the provider.", quote_fragments: [BELLVIEW_ROW] }),
    claim({ id: "c2", handle: "S1", text: "Check the provider's outage page.", quote_fragments: [RIVERSIDE_ROW] })] }) });
  it("CPX-009: a Bellview-only rule is dropped (d6) for a Riverside Duplex A question, the property-neutral rule stays", () => {
    const r = wifi("At Riverside Duplex A the Wi-Fi is still down 3 hours after the guest restarted the router. What are my next steps?");
    expect(r.claims.map((c) => c.id)).toEqual(["c2"]);
    expect(r.dropped.find((d) => d.id === "c1")?.failed).toContain("d6:property_scope");
  });
  it("matching property: the same Bellview rule is kept for a Bellview question", () => {
    const r = wifi("At Bellview Tower 1207 the Wi-Fi is still down. What are my next steps?");
    expect(r.claims.map((c) => c.id).sort()).toEqual(["c1", "c2"]);
  });
  it("a question that names no property keeps every property's rule (comparison and enumeration questions)", () => {
    expect(wifi("The Wi-Fi is still down. What are my next steps?").claims).toHaveLength(2);
  });
  it("through the pipeline the property scope is read from the corpus and the wrong-property claim never reaches the answer", async () => {
    const model = seqModel(out({ asks: [ask("a1", "Wi-Fi is still down")], claims: [
      claim({ id: "c1", handle: "S1", text: "Bellview Tower 1207 offline: call the building's front desk, not the provider.", quote_fragments: [BELLVIEW_ROW] }),
      claim({ id: "c2", handle: "S1", text: "Check the provider's outage page.", quote_fragments: [RIVERSIDE_ROW] })] }));
    const o = answerOf(await run("At Riverside Duplex A the Wi-Fi is still down. What are my next steps?", ["SOP04#4"], model));
    expect(o.answer.claims.map((c) => c.id)).toEqual(["c2"]);
    expect(o.dropped.some((d) => d.id === "c1" && d.failed.includes("d6:property_scope"))).toBe(true);
  });
});

// ===================================================================================================================
describe("Priority 5: answer completeness (generation guidance; behaviour with a real model is not verifiable offline)", () => {
  it("the answer prompt asks for limits, approval rules and every needed table row, without forcing adjacent facts, and stays generic", () => {
    expect(SYSTEM_PROMPT).toContain("Completeness: answer every part of each ask");
    expect(SYSTEM_PROMPT).toContain("include the limits, amounts and approval rules stated in the same row, sentence or list item");
    expect(SYSTEM_PROMPT).toContain("Do not add facts that no ask needs");
    expect(SYSTEM_PROMPT).toContain("Property scope");
  });
  it("a multi-row table answer keeps every row the model quotes (e.g. both the in-time and the late case)", () => {
    const rows = ["Cleanliness issue fixed within 3 hours | Free late check-out (1:30 PM) if the calendar allows | Any money",
      "Cleanliness issue not fixed within 3 hours | 10% of one night | More than 10% of one night"];
    const r = verifyModelOutput({ output: out({ asks: [ask("a1", "compensation can I offer on my own")], claims: [
      claim({ id: "c1", handle: "S1", text: "Fixed within 3 hours: free late check-out (1:30 PM) if the calendar allows.", quote_fragments: [rows[0]] }),
      claim({ id: "c2", handle: "S1", text: "Not fixed within 3 hours: 10% of one night.", quote_fragments: [rows[1]] })] }),
      question: "What compensation can I offer on my own for a dirty bathroom?", context: ctx("SOP06#4"), nameMasks });
    expect(r.answer.claims.map((c) => c.id)).toEqual(["c1", "c2"]);
    expect(r.answer.claims[1].quote_fragments[0]).toBe("| Situation | VA can approve | Needs Lead approval |");
  });
});
