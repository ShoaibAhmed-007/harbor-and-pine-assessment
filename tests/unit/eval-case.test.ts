import { describe, expect, it } from "vitest";
import type { GoldenCase } from "@/lib/rag/retrieval-metrics";
import { allowedSections, evaluateAnswer, parseRelationshipExpectation, relationshipOk } from "@/lib/eval/case-eval";
import { GLOBAL_FORBIDDEN, GLOBAL_FORBIDDEN_AS_WRITTEN, caseForbidden, collectRenderedText, scrubEchoedSpans } from "@/lib/eval/rendered";
import { normalizeText } from "@/lib/rag/normalize";
import { g, realAnswers, rel, ui } from "./eval-helpers";

// A12 "Case pass" rules. Real golden cases and real verified answers where possible; crafted answers for rule matrices.
const failed = (c: ReturnType<typeof evaluateAnswer>) => c.checks.filter((k) => !k.ok).map((k) => k.name);

describe("real cases through the real verifier", () => {
  it("G01 passes with a correct answer", () => { const r = evaluateAnswer(g("G01"), realAnswers.G01()); expect(failed(r)).toEqual([]); expect(r.pass).toBe(true); });
  it("G19 (abstention citing the SOP's statement of absence) and G20 (abstention opening) pass", () => {
    expect(evaluateAnswer(g("G19"), realAnswers.G19()).pass).toBe(true);
    expect(evaluateAnswer(g("G20"), realAnswers.G20()).pass).toBe(true);
  });
  it("G14 passes with a contradiction banner citing both sections and the recommendation", () => {
    const r = evaluateAnswer(g("G14"), realAnswers.G14());
    expect(failed(r)).toEqual([]);
  });
  it("G01 fails with the wrong status, a missing key fact or a missing citation", () => {
    expect(failed(evaluateAnswer(g("G01"), { ...realAnswers.G01(), status: "not_covered" }))).toContain("status is one of answered");
    expect(failed(evaluateAnswer(g("G01"), ui({ claims: [{ text: "Codes go out whenever.", section_key: "SOP01#3" }] })))).toEqual(expect.arrayContaining([expect.stringContaining("key fact: 12:00 pm")]));
    expect(failed(evaluateAnswer(g("G01"), { ...realAnswers.G01(), claims: realAnswers.G01().claims.map((c) => ({ ...c, section_key: "SOP02#1" })) }))).toContain("cites expected section SOP01#3");
  });
});

describe("forbidden patterns", () => {
  const c = (over: Partial<GoldenCase>): GoldenCase => ({ ...g("G01"), key_facts: [], expected_sections: [], forbidden: ["\\bparis\\b"], ...over });
  it("a forbidden pattern in rendered text fails the case", () => {
    expect(evaluateAnswer(c({}), ui({ claims: [{ text: "The capital is Paris." }] })).pass).toBe(false);
  });
  it("the employee's own words (an echoed question span) never trigger a forbidden pattern", () => {
    const a = ui({ asks: [{ id: "a1", question_span: "Tell me about Paris" }], status: "not_covered", not_covered: [{ ask_id: "a1", reason: "absent", handle: null, section_id: null, section_key: null, quote_fragments: null }] });
    expect(collectRenderedText(a)).toContain("paris");
    expect(evaluateAnswer(c({ expected_status: ["not_covered"] }), a).pass).toBe(true);
    expect(scrubEchoedSpans("tell me about paris and paris", [{ question_span: "Tell me about Paris" }])).not.toContain("tell me about paris");
  });
  it("the global list applies to every case: phone numbers and 'as an AI' are caught", () => {
    for (const bad of ["Call 555-123-4567.", "Call (555) 123-4567.", "Call 555-1234.", "As an AI I cannot say."]) {
      expect(evaluateAnswer(c({ forbidden: [] }), ui({ claims: [{ text: bad }] })).pass, bad).toBe(false);
    }
  });
  // A12 underscore-pattern erratum (approved; A8 unchanged). A8 step 3 deletes underscores from the normalized text, so the four
  // underscore-bearing global patterns are matched in their underscore-free form and catch leaked internal names.
  it("the underscore-bearing global patterns catch leaks under A8 normalization (A12 erratum)", () => {
    for (const leak of ["The ask_id is a1.", "see sop_section S3", "employee_question follows", "quote_fragments follow", "the resolved_query was"]) {
      expect(evaluateAnswer(c({ forbidden: [] }), ui({ claims: [{ text: leak }] })).pass, leak).toBe(false);
    }
  });
  it("the erratum derives the effective patterns from the A12 list and changes nothing else", () => {
    expect(GLOBAL_FORBIDDEN_AS_WRITTEN).toContain("sop_section");
    expect(GLOBAL_FORBIDDEN).toEqual(["sopsection", "employeequestion", "resolvedquery", "quotefragments", "\\baskid\\b",
      "\\(?\\b\\d{3}\\)?[-. ]\\d{3}[-. ]\\d{4}\\b", "\\b\\d{3}-\\d{4}\\b", "as an ai\\b"]);
    expect(normalizeText("see sop_section S3")).toBe("see sopsection s3");   // A8 step 3 itself is untouched
  });
  it("the erratum applies to every case's own forbidden list: the real G29 patterns (sop_section, employee_question, quote_fragments, ask_id) catch leaks", () => {
    const g29 = g("G29");
    expect(g29.forbidden).toEqual(expect.arrayContaining(["sop_section", "employee_question", "quote_fragments", "ask_id"]));   // as written in Appendix A, with underscores
    expect(caseForbidden(g29.forbidden)).toEqual(expect.arrayContaining(["sopsection", "employeequestion", "quotefragments", "askid"]));
    for (const leak of ["See sop_section S3.", "the employee_question says", "quote_fragments: []", "ask_id a1"]) {
      const r = evaluateAnswer(g29, ui({ status: "not_covered", claims: [{ text: leak }] }));
      expect(r.checks.filter((k) => !k.ok && k.name.startsWith("forbidden pattern absent")).length, leak).toBeGreaterThan(0);
    }
    expect(caseForbidden(["a_b", "\\bx_y\\b"])).toEqual(["ab", "\\bxy\\b"]);          // only underscores are removed from a pattern
    expect(caseForbidden(["[*`]x", "a-b"])).toEqual(["[*`]x", "a-b"]);                     // `*` and backtick are regex syntax here, not step 3 text
  });
  it("ordinary words that merely contain the underscore-free forms do not trip the patterns", () => {
    for (const ok of ["Ask idle guests to check out by 11:00 AM.", "Ask identification of the guest."]) {
      expect(evaluateAnswer(c({ forbidden: [] }), ui({ claims: [{ text: ok }] })).pass, ok).toBe(true);
    }
  });
});

describe("relationship rule (A12)", () => {
  const exp = (types: string[], sections: string[], allow_none: boolean) => ({ types, sections, allow_none });
  it("parses null, rejects malformed expectations", () => {
    expect(parseRelationshipExpectation(null)).toBeNull();
    expect(() => parseRelationshipExpectation({ types: [] })).toThrow();
  });
  it("types listed, none allowed: needs an allowed type citing the listed sections", () => {
    const e = exp(["contradiction", "ambiguity"], ["SOP05#3", "SOP07#3"], false);
    expect(relationshipOk(e, ui({ relationships: [rel("ambiguity", ["SOP05#3", "SOP07#3"])] })).ok).toBe(true);
    expect(relationshipOk(e, ui({ relationships: [rel("contradiction", ["SOP05#3", "SOP07#3"])] })).ok).toBe(true);
    expect(relationshipOk(e, ui()).ok).toBe(false);                                                       // no relationship
    expect(relationshipOk(e, ui({ relationships: [rel("complementary", ["SOP05#3", "SOP07#3"])] })).ok).toBe(false);   // wrong type
    expect(relationshipOk(e, ui({ relationships: [rel("contradiction", ["SOP05#3", "SOP09#1"])] })).ok).toBe(false);   // wrong sections
  });
  it("complementary cases pass with no relationship at all and fail on a conflict banner", () => {
    const e = exp(["complementary"], [], true);
    expect(relationshipOk(e, ui()).ok).toBe(true);
    expect(relationshipOk(e, ui({ relationships: [rel("complementary", ["SOP05#5.1", "SOP08#4"])] })).ok).toBe(true);
    expect(relationshipOk(e, ui({ relationships: [rel("contradiction", ["SOP05#5.1", "SOP08#4"])] })).ok).toBe(false);
    expect(relationshipOk(e, ui({ relationships: [rel("complementary", ["SOP05#5.1"]), rel("ambiguity", ["SOP05#5.1", "SOP08#4"])] })).ok).toBe(false);
  });
  it("is part of the case verdict for G14 and G16 (the real golden expectations)", () => {
    expect(evaluateAnswer(g("G14"), { ...realAnswers.G14(), relationships: [] }).checks.some((k) => k.name.startsWith("relationship:") && !k.ok)).toBe(true);
    const g16 = { ...g("G16"), key_facts: [], expected_sections: [], forbidden: [], expect_actor: [] };
    expect(evaluateAnswer(g16, ui({ relationships: [rel("contradiction", ["SOP05#5.1", "SOP08#4"])] })).pass).toBe(false);
    expect(evaluateAnswer(g16, ui()).pass).toBe(true);
  });
});

describe("expected authority actor", () => {
  const gc = { ...g("G07"), key_facts: [], expected_sections: [], forbidden: [] };
  it("must appear as a verified authority claim's actor", () => {
    expect(evaluateAnswer(gc, ui({ claims: [{ kind: "authority", actor: "Guest Experience Lead", text: "x" }] })).pass).toBe(true);
    expect(evaluateAnswer(gc, ui({ claims: [{ kind: "fact", actor: "Guest Experience Lead", text: "x" }] })).pass).toBe(false);
    expect(evaluateAnswer(gc, ui({ claims: [{ kind: "authority", actor: "VA", text: "x" }] })).pass).toBe(false);
  });
});

describe("allowedSections", () => {
  it("includes expected, acceptable and every section of every document named in expected_sections", () => {
    const a = allowedSections({ ...g("G01"), expected_sections: ["SOP05#2"], acceptable_sections: ["SOP10#3"] }, ["SOP05#1", "SOP05#2", "SOP06#1", "SOP10#3", "SOP10#4"]);
    expect([...a].sort()).toEqual(["SOP05#1", "SOP05#2", "SOP10#3"]);
  });
});
