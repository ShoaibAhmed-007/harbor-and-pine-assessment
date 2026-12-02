import { describe, expect, it } from "vitest";
import { EntailmentShape, applyEntailment, buildEntailmentInput, entailmentJsonSchema, parseEntailmentOutput, validateEntailment, type EntailmentOutput } from "@/lib/rag/entailment";
import { verifyStage1, verifyModelOutput, finalizeAnswer } from "@/lib/rag/verify";
import { regenerationTrigger, buildFeedback, containsNumber } from "@/lib/rag/regenerate";
import { ask, claim, ctx, emptyOutput, nameMasks } from "./rag-fixtures";

// A8 stage 2, pure parts: schema, input, id validation, verdict application, and the stage 1 / stage 2 separation.
const Q = "Who decides whether to cancel the booking?";
const gel = claim({ id: "c1", handle: "S1", kind: "authority", actor: "Guest Experience Lead", text: "The Guest Experience Lead decides whether to cancel the booking.",
  quote_fragments: ["the Guest Experience Lead decides whether to cancel the booking"] });
const va = claim({ id: "c2", handle: "S1", kind: "exception", text: "The VA never cancels on their own.", quote_fragments: ["The VA never cancels on their own"] });
const s1 = () => verifyStage1({ output: { ...emptyOutput(), asks: [ask("a1", "decides whether to cancel the booking")], claims: [gel, va] }, question: Q, context: ctx("SOP05#3"), nameMasks });
const out = (c: EntailmentOutput["claims"], r: EntailmentOutput["relationships"] = []): EntailmentOutput => ({ claims: c, relationships: r });
const v = (id: string, verdict: "supported" | "partial" | "unsupported" = "supported", answers_ask = true, reason = "r") => ({ id, verdict, answers_ask, reason });

describe("schema", () => {
  it("is strict: every key required, no extras, exactly three verdicts", () => {
    expect(parseEntailmentOutput('{"claims":[],"relationships":[]}').ok).toBe(true);
    for (const bad of ['{"claims":[]}', '{"claims":[],"relationships":[],"x":1}', '{"claims":[{"id":"c1","verdict":"indeterminate","answers_ask":true,"reason":"r"}],"relationships":[]}',
      '{"claims":[{"id":"c1","verdict":"supported","answers_ask":"yes","reason":"r"}],"relationships":[]}', '{"claims":[{"id":"c1","verdict":"supported","answers_ask":true}],"relationships":[]}',
      '{"claims":[],"relationships":[{"id":"r1"}]}', "nope", "null"]) expect(parseEntailmentOutput(bad).ok, bad).toBe(false);
  });
  it("the JSON schema sent to OpenAI forbids extra properties at every level and lists exactly the three verdicts", () => {
    const j = entailmentJsonSchema() as { additionalProperties: boolean; required: string[]; properties: { claims: { items: { additionalProperties: boolean; required: string[]; properties: { verdict: { enum: string[] } } } } } };
    expect(j.additionalProperties).toBe(false);
    expect(j.required.sort()).toEqual(["claims", "relationships"]);
    expect(j.properties.claims.items.additionalProperties).toBe(false);
    expect(j.properties.claims.items.required.sort()).toEqual(["answers_ask", "id", "reason", "verdict"]);
    expect(j.properties.claims.items.properties.verdict.enum).toEqual(["supported", "partial", "unsupported"]);
    expect(Object.keys(EntailmentShape.shape)).toEqual(["claims", "relationships"]);
  });
});

describe("id validation", () => {
  const expected = { claimIds: ["c1", "c2"], relationshipIds: ["r1"] };
  it("accepts a complete answer", () => {
    const r = validateEntailment(expected, out([v("c1"), v("c2")], [{ id: "r1", type_ok: true }]));
    expect(r).toMatchObject({ ok: true, missingClaims: [], missingRelationships: [] });
  });
  it("missing expected ids are reported, not fatal", () => {
    expect(validateEntailment(expected, out([v("c1")]))).toMatchObject({ ok: true, missingClaims: ["c2"], missingRelationships: ["r1"] });
  });
  it("unknown ids and duplicate ids invalidate the whole batch", () => {
    expect(validateEntailment(expected, out([v("c1"), v("c9")]))).toEqual({ ok: false, error: "unknown_id" });
    expect(validateEntailment(expected, out([v("c1"), v("c1")]))).toEqual({ ok: false, error: "duplicate_id" });
    expect(validateEntailment(expected, out([v("c1")], [{ id: "r2", type_ok: true }]))).toEqual({ ok: false, error: "unknown_id" });
    expect(validateEntailment(expected, out([v("c1")], [{ id: "r1", type_ok: true }, { id: "r1", type_ok: false }]))).toEqual({ ok: false, error: "duplicate_id" });
  });
  it("a claim id is not a relationship id (separate namespaces)", () => {
    expect(validateEntailment({ claimIds: ["r1"], relationshipIds: ["r1"] }, out([v("r1")], [{ id: "r1", type_ok: true }])).ok).toBe(true);
  });
  it("caps the stored reason", () => {
    const r = validateEntailment({ claimIds: ["c1"], relationshipIds: [] }, out([v("c1", "supported", true, "x".repeat(900))]));
    expect(r.ok && r.claims.get("c1")!.reason.length).toBe(300);
  });
});

describe("application", () => {
  it("keeps supported + answers_ask only and records the judgement on the kept claim", () => {
    const st = s1();
    const val = validateEntailment({ claimIds: ["c1", "c2"], relationshipIds: [] }, out([v("c1", "supported", true, "ok"), v("c2", "supported", false, "off topic")]));
    if (!val.ok) throw new Error("invalid");
    const a = applyEntailment(st, val);
    expect(a.claims.map((c) => c.id)).toEqual(["c1"]);
    expect(a.claims[0].verification).toMatchObject({ d1: true, entailment: "supported", answers_ask: true, reason: "ok" });
    expect(a.dropped).toEqual([{ item: "claim", id: "c2", failed: ["e_not_answering"] }]);
    expect(a.failedClaims).toEqual([expect.objectContaining({ id: "c2", reason: "off topic", codes: ["entailment:supported:not_answering_ask"] })]);
  });
  it("does not mutate stage 1's claims", () => {
    const st = s1(), before = JSON.stringify(st.claims);
    const val = validateEntailment({ claimIds: ["c1", "c2"], relationshipIds: [] }, out([v("c1"), v("c2")]));
    if (!val.ok) throw new Error("invalid");
    applyEntailment(st, val);
    expect(JSON.stringify(st.claims)).toBe(before);
    expect(st.claims[0].verification.entailment).toBeNull();
  });
});

describe("input", () => {
  it("carries exactly A8's fields and nothing about other sections or model reasoning", () => {
    const st = s1();
    const i = buildEntailmentInput(st, ctx("SOP05#3"));
    expect(Object.keys(i.claims[0]).sort()).toEqual(["actor", "heading_path", "id", "kind", "owner", "question_span", "quote_fragments", "text"]);
    expect(i.claims[0]).toMatchObject({ question_span: "decides whether to cancel the booking", actor: "Guest Experience Lead" });
    expect(i.claims[0].owner).toBeTruthy();
  });
});

describe("stage 1 / stage 2 separation", () => {
  it("stage 1 alone computes no status and leaves entailment unset", () => {
    const st = s1();
    expect(st).not.toHaveProperty("status");
    expect(st.claims.every((c) => c.verification.entailment === null)).toBe(true);
  });
  it("verifyModelOutput is exactly stage 1 + finalize (the M1 path is unchanged)", () => {
    const input = { output: { ...emptyOutput(), asks: [ask("a1", "decides whether to cancel the booking")], claims: [gel, va] }, question: Q, context: ctx("SOP05#3"), nameMasks };
    expect(verifyModelOutput(input)).toEqual(finalizeAnswer(verifyStage1(input)));
  });
  it("status follows the entailment survivors: an ask whose claims all fail stage 2 gets `unverified`", () => {
    const st = s1();
    const val = validateEntailment({ claimIds: ["c1", "c2"], relationshipIds: [] }, out([v("c1", "partial"), v("c2", "unsupported")]));
    if (!val.ok) throw new Error("invalid");
    const f = finalizeAnswer(st, applyEntailment(st, val));
    expect(f.answer.status).toBe("not_covered");
    expect(f.answer.not_covered).toEqual([expect.objectContaining({ reason: "unverified", handle: null, quote_fragments: null })]);
  });
});

describe("regeneration policy", () => {
  const failedOf = (kind: "authority" | "fact", text: string, ask_id = "a1") => [{ id: "x", ask_id, kind, text, codes: ["d2:not_found"] }] as never;
  const covered = () => verifyModelOutput({ output: { ...emptyOutput(), asks: [ask("a1", "decides whether to cancel the booking")], claims: [va] }, question: Q, context: ctx("SOP05#3"), nameMasks }).answer;
  const sub = new Set(["a1"]);
  it("authority, number, or lost-ask triggers; nothing else does", () => {
    expect(regenerationTrigger(failedOf("authority", "The Lead decides."), covered(), sub).reasons).toEqual(["authority_claim_failed"]);
    expect(regenerationTrigger(failedOf("fact", "Wait 12 hours."), covered(), sub).reasons).toEqual(["claim_with_number_failed"]);
    expect(regenerationTrigger(failedOf("fact", "The VA waits."), covered(), sub)).toEqual({ regenerate: false, reasons: [] });
    const lost = verifyModelOutput({ output: { ...emptyOutput(), asks: [ask("a1", "decides whether to cancel the booking")] }, question: Q, context: ctx("SOP05#3"), nameMasks }).answer;
    expect(regenerationTrigger([], lost, sub).reasons).toEqual(["ask_lost_all_claims"]);
    expect(regenerationTrigger([], lost, new Set()).regenerate).toBe(false);          // the model submitted no claims for it: nothing was lost
  });
  it("number detection reuses D3's quantity rules", () => {
    expect(containsNumber("Wait twelve hours")).toBe(true);
    expect(containsNumber("The VA waits")).toBe(false);
  });
  it("feedback lists ids and reasons, is capped per line, and never contains a newline inside a line", () => {
    const fb = buildFeedback([{ id: "c1", ask_id: "a1", kind: "fact", text: "t", codes: ["entailment:partial"], reason: "adds\na scope " + "y".repeat(500) }], ["a2"]);
    const lines = fb.split("\n");
    expect(lines[0].startsWith("claim c1: entailment:partial - adds a scope")).toBe(true);
    expect(lines[0].length).toBeLessThanOrEqual(240);
    expect(lines[1]).toBe("asks left without any verified claim: a2");
  });
});
