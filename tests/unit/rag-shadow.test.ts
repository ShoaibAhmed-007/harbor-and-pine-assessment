import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { verifyModelOutput } from "@/lib/rag/verify";
import type { ModelOutput, VerifiedAnswer } from "@/lib/rag/schema";
import { runShadowChecks } from "@/lib/rag/shadow";
import { checkAuthorityConflicts } from "@/lib/rag/shadow/authority-conflict";
import { checkUnsupportedTerms } from "@/lib/rag/shadow/unsupported-terms";
import { ask, claim, ctx, emptyOutput, nameMasks, section } from "./rag-fixtures";

// R1-C/R1-D. SHADOW checks: they report what an enforced check would do and never change the answer. Every fixture is real SOP text
// from /sops, run through the REAL verifier first, so a fixture that is not verifiable fails here instead of passing silently.
const line = (key: string, includes: string) => {
  const l = section(key).s.content_md.split("\n").find((x) => x.includes(includes));
  if (!l) throw new Error(`fixture: no line in ${key} containing "${includes}"`);
  return l.trim();
};
const tableHeader = (key: string) => section(key).s.content_md.split("\n").find((x) => x.trim().startsWith("|"))!.trim();
const out = (over: Partial<ModelOutput>): ModelOutput => ({ ...emptyOutput(), ...over });
function verified(output: ModelOutput, question: string, ...keys: string[]): VerifiedAnswer {
  const r = verifyModelOutput({ output, question, context: ctx(...keys), nameMasks });
  // the fixture must survive the real verifier untouched, except that a claim restating a side of a reported conflict is shown once, in the conflict block
  const unexpected = r.dropped.filter((d) => !(d.item === "claim_superseded" && d.failed.includes("restates_side_of_conflict")));
  expect(unexpected, JSON.stringify(unexpected)).toEqual([]);
  return r.answer;
}
const deepFreeze = <T>(o: T): T => { if (o && typeof o === "object") { Object.values(o as object).forEach(deepFreeze); Object.freeze(o); } return o; };

// ---- the exact structure of the F1 conflict failure: complementary label, scope-qualified claims, two different actors ----
const Q_CANCEL = "Who is allowed to cancel a guest's booking?";
const GEL_FRAG = "the Guest Experience Lead decides whether to cancel the booking";
const HOLD_FRAG = "If the hold still fails 24 hours before check-in";
const VA_FRAG = "The VA never cancels on their own";
const OPS_FRAG = "only the Operations Manager can cancel";
const f1Output = (relType: "complementary" | "ambiguity" = "complementary"): ModelOutput => out({
  asks: [ask("a1", Q_CANCEL)],
  claims: [
    claim({ id: "c1", handle: "S1", kind: "authority", actor: "Guest Experience Lead", text: "The Guest Experience Lead decides whether to cancel a booking for a failed deposit hold.", quote_fragments: [GEL_FRAG] }),
    claim({ id: "c2", handle: "S1", kind: "exception", text: "The deposit-hold cancellation decision applies if the hold still fails 24 hours before check-in.", quote_fragments: [HOLD_FRAG] }),
    claim({ id: "c3", handle: "S1", kind: "exception", text: "The VA never cancels on their own under the deposit-hold procedure.", quote_fragments: [VA_FRAG] }),
    claim({ id: "c4", handle: "S2", kind: "authority", actor: "Operations Manager", text: "Only the Operations Manager can cancel a booking under the flagged-booking procedure.", quote_fragments: [OPS_FRAG] }),
    claim({ id: "c5", handle: "S2", kind: "procedure", text: "Send a flagged booking to the Operations Manager if the guest does not confirm the rules within 12 hours or mentions an event.",
      quote_fragments: ["If the guest does not confirm the rules within 12 hours, or mentions an event, send the booking to the Operations Manager"] }),
  ],
  relationships: [{ ask_id: "a1", type: relType, sources: [{ handle: "S1", quote_fragments: [GEL_FRAG, VA_FRAG] }, { handle: "S2", quote_fragments: [OPS_FRAG] }] }],
});

describe("F1 conflict structure (SOP05#3 vs SOP07#3, labelled complementary)", () => {
  const answer = verified(f1Output(), Q_CANCEL, "SOP05#3", "SOP07#3");
  it("the CURRENT verifier accepts it as a complementary relationship: no banner, no recommendation (the problem being shadowed)", () => {
    expect(answer.relationships).toHaveLength(1);
    expect(answer.relationships[0]).toMatchObject({ type: "complementary", recommendation: null });
    expect(answer.claims.map((c) => c.id)).toEqual(["c1", "c2", "c3", "c4", "c5"]);
    expect(answer.status).toBe("answered");
  });
  it("2b would force an ambiguity relationship for the two different actors, with evidence a reviewer can check", () => {
    const f = checkAuthorityConflicts(answer);
    expect(f).toHaveLength(1);
    expect(f[0]).toMatchObject({ ask_id: "a1", question_span: Q_CANCEL, proposed: "force_ambiguity", model_relationship_types: ["complementary"] });
    expect(f[0].shared_action_terms).toEqual(expect.arrayContaining(["cancel", "book"]));
    expect(f[0].exclusivity_cues).toContain("only");           // cues are read from the pair's own claims and quotes only
    expect([f[0].a.actor, f[0].b.actor].sort()).toEqual(["Guest Experience Lead", "Operations Manager"]);
    expect([f[0].a.section_key, f[0].b.section_key].sort()).toEqual(["SOP05#3", "SOP07#3"]);
    expect(f[0].a.text.length).toBeGreaterThan(0);
    expect([...f[0].a.quote_fragments, ...f[0].b.quote_fragments]).toEqual([GEL_FRAG, OPS_FRAG]);
  });
  it("2b proposes nothing when the model already reported an ambiguity", () => {
    const f = checkAuthorityConflicts(verified(f1Output("ambiguity"), Q_CANCEL, "SOP05#3", "SOP07#3"));
    // the verifier now shows a reported conflict once (its restating claims are superseded), so there is nothing left to propose
    expect(f.every((x) => x.proposed === "none")).toBe(true);
  });
  it("2a flags the scope qualifiers the model added, with the claim text, the unsupported terms and the quote that fails to support them", () => {
    const f = checkUnsupportedTerms(answer);
    const byId = Object.fromEntries(f.map((x) => [x.claim_id, x]));
    for (const id of ["c1", "c3", "c4"]) expect(byId[id]?.proposed, id).toBe("drop");
    expect(byId.c3.novel_terms).toEqual(expect.arrayContaining(["deposit", "procedure"]));
    expect(byId.c3.scope_phrases.join(" ")).toContain("under the deposit-hold procedure");
    expect(byId.c4.novel_terms).toEqual(expect.arrayContaining(["flagged", "procedure"]));
    expect(byId.c4.scope_phrases.join(" ")).toContain("under the flagged-booking procedure");
    expect(byId.c4.quote_fragments).toEqual([OPS_FRAG]);
    expect(byId.c4.text).toBe("Only the Operations Manager can cancel a booking under the flagged-booking procedure.");
  });
});

describe("unsupported scope qualifiers (2a)", () => {
  const va = (text: string) => verified(out({ asks: [ask("a1", Q_CANCEL)], claims: [claim({ id: "c1", handle: "S1", kind: "exception", text, quote_fragments: [VA_FRAG] })] }), Q_CANCEL, "SOP05#3");
  it("flags an added 'under the <x> procedure' scope and not the same claim without it", () => {
    expect(checkUnsupportedTerms(va("The VA never cancels on their own under the deposit-hold procedure."))[0]).toMatchObject({ proposed: "drop" });
    expect(checkUnsupportedTerms(va("The VA never cancels on their own."))).toEqual([]);
  });
  it("flags other added scope forms: 'during', 'for', 'when' phrases with new words", () => {
    for (const text of ["The VA never cancels on their own during weekend arrivals.", "The VA never cancels on their own for direct reservations.", "The VA never cancels on their own when payment screening applies."]) {
      const f = checkUnsupportedTerms(va(text));
      expect(f, text).toHaveLength(1);
      expect(f[0].proposed, text).toBe("drop");
    }
  });
  it("a scope phrase made only of words that ARE in the quote is not flagged (a known blind spot: the check sees words, not meaning)", () => {
    expect(checkUnsupportedTerms(va("The VA never cancels on their own."))).toEqual([]);
  });
});

describe("legitimate paraphrases are not flagged by 2a", () => {
  const cases: { key: string; question: string; text: string; frags: string[]; kind?: "fact" | "procedure" }[] = [
    { key: "SOP01#3", question: "What is the earliest time a door code can be sent to a guest?", text: "Never send door codes earlier than 12:00 PM on the arrival day, even when the guest asks.",
      frags: ["Never send door codes earlier than 12:00 PM on the arrival day", "even if the guest asks"] },
    { key: "SOP05#3", question: Q_CANCEL, text: "The Guest Experience Lead decides whether to cancel the booking when the hold still fails 24 hours before check-in.",
      frags: ["If the hold still fails 24 hours before check-in, the Guest Experience Lead decides whether to cancel the booking"] },
    { key: "SOP05#3", question: Q_CANCEL, text: "The Guest Experience Lead decides, and the VA never cancels on their own.", frags: ["the Guest Experience Lead decides", VA_FRAG] },
    { key: "SOP04#2", question: "Can I send the Wi-Fi password in chat?", text: "Send the password in chat only if the guest cannot find the welcome book.",
      frags: ["send the password in chat only if the guest cannot find the welcome book"] },
  ];
  for (const c of cases) it(`${c.key}: "${c.text.slice(0, 60)}..."`, () => {
    const a = verified(out({ asks: [ask("a1", c.question.slice(0, 40))], claims: [claim({ id: "c1", handle: "S1", text: c.text, quote_fragments: c.frags })] }), c.question, c.key);
    expect(checkUnsupportedTerms(a)).toEqual([]);
  });
  it("KNOWN FALSE POSITIVE: new verbs that are not in the quote ('costs', 'moves') are reported as review, not drop", () => {
    const a = verified(out({ asks: [ask("a1", "standard early check-in cost")], claims: [claim({ id: "c1", handle: "S1", text: "Standard early check-in costs $35 and moves check-in to 1:00 PM.",
      quote_fragments: [tableHeader("SOP02#4.1"), line("SOP02#4.1", "Standard early check-in")] })] }), "What does standard early check-in cost and when is it available?", "SOP02#4.1");
    const f = checkUnsupportedTerms(a);
    expect(f).toHaveLength(1);
    expect(f[0].proposed).toBe("review");
    expect(f[0].novel_terms).toEqual(expect.arrayContaining(["costs"]));
    expect(f[0].scope_phrases).toEqual([]);
  });
});

describe("controls: complementary and multi-actor compatible answers (G16, G17, G07 shapes)", () => {
  it("G16: three sections, one actor, complementary relationship: nothing proposed by either check", () => {
    const q = "What do we charge for an unregistered pet?";
    const a = verified(out({
      asks: [ask("a1", q)],
      claims: [
        claim({ id: "c1", handle: "S1", text: "Deduction for an unregistered pet found: $150.", quote_fragments: [tableHeader("SOP05#5.1"), line("SOP05#5.1", "Unregistered pet found")] }),
        claim({ id: "c2", handle: "S2", text: "Unregistered pet found: $150 fine and the normal pet fee.", quote_fragments: [tableHeader("SOP08#4"), line("SOP08#4", "Unregistered pet found")] }),
        claim({ id: "c3", handle: "S3", kind: "authority", actor: "Guest Experience Lead", text: "Charge the $150 fine and pet fee with approval from the Guest Experience Lead.",
          quote_fragments: ["If confirmed or clear evidence exists, charge the $150 fine + pet fee (approval from the Guest Experience Lead, SOP 05)"] }),
      ],
      relationships: [{ ask_id: "a1", type: "complementary", sources: [{ handle: "S1", quote_fragments: [tableHeader("SOP05#5.1"), line("SOP05#5.1", "Unregistered pet found")] },
        { handle: "S2", quote_fragments: [tableHeader("SOP08#4"), line("SOP08#4", "Unregistered pet found")] }] }],
    }), q, "SOP05#5.1", "SOP08#4", "SOP08#7");
    expect(a.relationships[0].type).toBe("complementary");
    const s = runShadowChecks(a);
    expect(s.unsupported_terms).toEqual([]);
    expect(s.authority_conflicts).toEqual([]);
  });
  it("G17: two sections, no authority claims, complementary relationship: nothing proposed", () => {
    const q = "Can I send the Wi-Fi password in chat?";
    const f1 = "send the password in chat only if the guest cannot find the welcome book", f2 = "password in the welcome book on the kitchen counter";
    const a = verified(out({
      asks: [ask("a1", q)],
      claims: [claim({ id: "c1", handle: "S1", text: "Send the password in chat only if the guest cannot find the welcome book.", quote_fragments: [f1] }),
        claim({ id: "c2", handle: "S2", text: "The password is in the welcome book on the kitchen counter.", quote_fragments: [f2] })],
      relationships: [{ ask_id: "a1", type: "complementary", sources: [{ handle: "S1", quote_fragments: [f1] }, { handle: "S2", quote_fragments: [f2] }] }],
    }), q, "SOP04#2", "SOP01#5");
    const s = runShadowChecks(a);
    expect(s.unsupported_terms).toEqual([]);
    expect(s.authority_conflicts).toEqual([]);
  });
  it("G07: two DIFFERENT actors in two sections for DIFFERENT actions: 2b proposes nothing", () => {
    const q = "Bellview Wi-Fi has been down 3 hours. What do I do?";
    const a = verified(out({
      asks: [ask("a1", "Bellview Wi-Fi has been down 3 hours")],
      claims: [
        claim({ id: "c1", handle: "S1", kind: "authority", actor: "Guest Experience Lead", text: "Offer a $25 credit per day without Wi-Fi, which the Guest Experience Lead approves.",
          quote_fragments: [tableHeader("SOP04#4"), line("SOP04#4", "Still not fixed after 2 hours")] }),
        claim({ id: "c2", handle: "S2", kind: "authority", actor: "VA", text: "The VA may offer the amounts in the VA can approve column on their own.",
          quote_fragments: ["The VA may offer the amounts in the \"VA can approve\" column on their own"] }),
      ],
    }), q, "SOP04#4", "SOP06#4");
    expect(a.claims).toHaveLength(2);
    expect(checkAuthorityConflicts(a)).toEqual([]);
  });
  it("2b does not fire for the same actor named in two sections, or two actors in one section", () => {
    const base = verified(f1Output(), Q_CANCEL, "SOP05#3", "SOP07#3");
    const sameActor: VerifiedAnswer = { ...base, claims: base.claims.map((c) => (c.id === "c4" ? { ...c, actor: "Guest Experience Lead" } : c)) };
    expect(checkAuthorityConflicts(sameActor)).toEqual([]);
    const oneSection: VerifiedAnswer = { ...base, claims: base.claims.map((c) => (c.id === "c4" ? { ...c, section_key: "SOP05#3" } : c)) };
    expect(checkAuthorityConflicts(oneSection)).toEqual([]);
  });
  it("2b notes different actors with a shared action but NO exclusivity cue without proposing anything (they may be alternatives)", () => {
    const base = verified(f1Output(), Q_CANCEL, "SOP05#3", "SOP07#3");
    const soft: VerifiedAnswer = { ...base, claims: base.claims.map((c) => ({ ...c, text: c.text.replace(/\b(never|only)\b/gi, "").replace(/\s+/g, " "), quote_fragments: c.quote_fragments.map((f) => f.replace(/\b(never|only)\b/gi, "")) })) };
    const f = checkAuthorityConflicts(soft);
    expect(f).toHaveLength(1);
    expect(f[0].proposed).toBe("none");
    expect(f[0].exclusivity_cues).toEqual([]);
  });
});

describe("short actor names (2b regression: the actor token is shorter than four characters)", () => {
  // Synthetic verified answers (not SOP text): the point is the actor comparison, not the verifier.
  const vc = (id: string, section_key: string, actor: string, text: string) => ({
    id, ask_id: "a1", kind: "authority", text, handle: "S1", section_id: `id-${section_key}`, section_key, quote_fragments: [text], actor,
    template_id: null, verification: { d1: true, d2: true, d3: true, d4: true, d5: true, entailment: null, answers_ask: null, reason: null },
  }) as unknown as VerifiedAnswer["claims"][number];
  const answerWith = (a: string, b: string): VerifiedAnswer => ({
    asks: [{ id: "a1", question_span: "Who may waive the fee?" }], asker_role_claim: false, relationships: [], not_covered: [], status: "answered",
    claims: [vc("c1", "SOP01#1", a, `Only the ${a} may waive the fee.`), vc("c2", "SOP02#1", b, `The ${b} may waive the fee for repeat guests.`)],
  });
  it("two claims by the same actor 'VA' in different sections, with a shared action and an exclusivity cue, propose nothing", () => {
    const f = checkAuthorityConflicts(answerWith("VA", "VA"));
    expect(f.filter((x) => x.proposed === "force_ambiguity")).toEqual([]);
    expect(f).toEqual([]);                                                  // recognized as one actor, so there is no pair to report
  });
  it("is not case- or spacing-sensitive for the identical short name", () => {
    expect(checkAuthorityConflicts(answerWith("VA", " va "))).toEqual([]);
  });
  it("genuinely different actors are unchanged: 'VA' versus 'Guest Experience Lead' with the same shape still proposes force_ambiguity", () => {
    const f = checkAuthorityConflicts(answerWith("VA", "Guest Experience Lead"));
    expect(f).toHaveLength(1);
    expect(f[0]).toMatchObject({ proposed: "force_ambiguity", shared_action_terms: expect.arrayContaining(["waiv"]) });
    expect(f[0].exclusivity_cues).toContain("only");
  });
  it("two different short names ('VA' and 'PM') are different actors, and no alias matching is attempted ('VA' is not 'Virtual Assistant')", () => {
    expect(checkAuthorityConflicts(answerWith("VA", "PM"))).toHaveLength(1);
    expect(checkAuthorityConflicts(answerWith("VA", "Virtual Assistant"))).toHaveLength(1);
  });
});

describe("shadow mode changes nothing", () => {
  it("runShadowChecks never mutates the answer (deep-frozen input does not throw) and leaves status, claims and relationships identical", () => {
    const answer = verified(f1Output(), Q_CANCEL, "SOP05#3", "SOP07#3");
    const before = JSON.stringify(answer);
    const frozen = deepFreeze(JSON.parse(before) as VerifiedAnswer);
    const report = runShadowChecks(frozen);
    expect(report.unsupported_terms!.length).toBeGreaterThan(0);
    expect(report.authority_conflicts!.length).toBeGreaterThan(0);
    expect(JSON.stringify(frozen)).toBe(before);
  });
  it("the verifier gives the same answer and drops whether or not the shadow checks run", () => {
    const run = () => verifyModelOutput({ output: f1Output(), question: Q_CANCEL, context: ctx("SOP05#3", "SOP07#3"), nameMasks });
    const first = run();
    runShadowChecks(first.answer);
    const second = run();
    expect(JSON.stringify(second)).toBe(JSON.stringify(first));
    expect(second.dropped).toEqual([]);
  });
  it("each check can be disabled independently", () => {
    const a = verified(f1Output(), Q_CANCEL, "SOP05#3", "SOP07#3");
    expect(runShadowChecks(a, { unsupportedTerms: false })).toMatchObject({ unsupported_terms: null });
    expect(runShadowChecks(a, { unsupportedTerms: false }).authority_conflicts!.length).toBe(1);
    expect(runShadowChecks(a, { authorityConflict: false })).toMatchObject({ authority_conflicts: null });
    expect(runShadowChecks(a, { authorityConflict: false }).unsupported_terms!.length).toBeGreaterThan(0);
  });
  it("no production module imports the shadow checks: verify, status, render, pipeline, chat handler and schema stay independent of them", () => {
    for (const f of ["lib/rag/verify.ts", "lib/rag/status.ts", "lib/rag/render.ts", "lib/rag/pipeline.ts", "lib/rag/schema.ts", "lib/rag/citations.ts", "lib/chat/handler.ts", "lib/chat/deps.ts"]) {
      expect(readFileSync(path.resolve(__dirname, "../..", f), "utf8"), f).not.toMatch(/shadow/i);
    }
  });
  it("the two checks do not import each other", () => {
    const dir = path.resolve(__dirname, "../../lib/rag/shadow");
    expect(readFileSync(path.join(dir, "unsupported-terms.ts"), "utf8")).not.toMatch(/authority-conflict/);
    expect(readFileSync(path.join(dir, "authority-conflict.ts"), "utf8")).not.toMatch(/unsupported-terms/);
  });
});
