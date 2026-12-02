import { describe, expect, it } from "vitest";
import { buildSignOff } from "@/lib/shared/signoff";
import type { ModelOutput } from "@/lib/rag/schema";
import { assistantMessage } from "../ui/helpers";
import { ask, claim, emptyOutput, owner } from "./rag-fixtures";

// B3: sign-off items come only from verified structured fields. Answers are built by the REAL verifier on real SOP text.
const out = (o: Partial<ModelOutput>): ModelOutput => ({ ...emptyOutput(), ...o });
const answer = (o: ModelOutput, q: string, keys: string[]) => assistantMessage(o, q, keys).answer!;
const GEL = claim({ id: "c1", ask_id: "a1", handle: "S1", kind: "authority", actor: "Guest Experience Lead", text: "The Guest Experience Lead decides whether to cancel the booking.",
  quote_fragments: ["the Guest Experience Lead decides whether to cancel the booking"] });
const sides = [{ handle: "S1", quote_fragments: ["the Guest Experience Lead decides whether to cancel the booking"] }, { handle: "S2", quote_fragments: ["only the Operations Manager can cancel"] }];

describe("approval", () => {
  it("a verified authority claim gives an approval item naming its verified actor", () => {
    const a = answer(out({ asks: [ask("a1", "cancel the booking")], claims: [GEL] }), "Who decides whether to cancel the booking?", ["SOP05#3"]);
    expect(buildSignOff(a)).toEqual([{ kind: "approval", label: "Approval required", roles: ["Guest Experience Lead"],
      detail: "The SOP gives Guest Experience Lead the authority here. Do not confirm the action to the guest until it is approved." }]);
  });
  it("several actors are listed once each", () => {
    const op = claim({ id: "c2", ask_id: "a1", handle: "S2", kind: "authority", actor: "Operations Manager", text: "Only the Operations Manager can cancel.", quote_fragments: ["only the Operations Manager can cancel"] });
    const a = answer(out({ asks: [ask("a1", "cancel the booking")], claims: [GEL, { ...GEL, id: "c3", text: "The Guest Experience Lead decides whether to cancel it." }, op] }), "Who can cancel?", ["SOP05#3", "SOP07#3"]);
    expect(buildSignOff(a).find((i) => i.kind === "approval")!.roles).toEqual(["Guest Experience Lead", "Operations Manager"]);
  });
});

describe("conflict and escalation", () => {
  it("a contradiction is a conflict item that asks for clarification from the owners of the conflicting SOPs", () => {
    const a = answer(out({ asks: [ask("a1", "allowed to cancel a guest's booking")], relationships: [{ ask_id: "a1", type: "contradiction", sources: sides }] }), "Who is allowed to cancel a guest's booking?", ["SOP05#3", "SOP07#3"]);
    const items = buildSignOff(a);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ kind: "conflict", label: "Conflicting SOPs" });
    expect(items[0].roles.sort()).toEqual([owner("SOP05"), owner("SOP07")].sort());
    expect(items[0].detail).toContain("“allowed to cancel a guest's booking”");
  });
  it("an ambiguity is an escalation item (unclear which SOP applies)", () => {
    const a = answer(out({ asks: [ask("a1", "allowed to cancel a guest's booking")], relationships: [{ ask_id: "a1", type: "ambiguity", sources: sides }] }), "Who is allowed to cancel a guest's booking?", ["SOP05#3", "SOP07#3"]);
    const items = buildSignOff(a);
    expect(items.map((i) => i.kind)).toEqual(["escalation"]);
    expect(items[0].detail).toMatch(/unclear which SOP applies/);
  });
  it("a conflict and an authority claim together give both items, conflict first (the verifier drops a claim that only restates a conflict side, so the claim here is a different one)", () => {
    const a = answer(out({ asks: [ask("a1", "allowed to cancel a guest's booking")], relationships: [{ ask_id: "a1", type: "contradiction", sources: sides }] }), "Who is allowed to cancel a guest's booking?", ["SOP05#3", "SOP07#3"]);
    const authority = { id: "c9", ask_id: "a1", kind: "authority" as const, text: "x", handle: "S1", section_id: "s", section_key: "SOP05#5.2", quote_fragments: [], actor: "Guest Experience Lead", template_id: null };
    expect(buildSignOff({ ...a, claims: [authority] }).map((i) => i.kind)).toEqual(["conflict", "approval"]);
  });
});

describe("answers that must NOT show the indicator", () => {
  const door = claim({ id: "c1", ask_id: "a1", handle: "S1", text: "Door codes are never sent earlier than 12:00 PM on the arrival day.", quote_fragments: ["Never send door codes earlier than 12:00 PM on the arrival day"] });
  it("an ordinary informational answer", () => {
    expect(buildSignOff(answer(out({ asks: [ask("a1", "earliest door code time")], claims: [door] }), "When can I send a door code?", ["SOP01#3"]))).toEqual([]);
  });
  it("a fact that merely mentions a manager or says 'escalate' in its text is not flagged (no keyword inference)", () => {
    const a = answer(out({ asks: [ask("a1", "flagged bookings")], claims: [claim({ id: "c1", ask_id: "a1", handle: "S1", kind: "fact",
      text: "A flagged booking is sent to the Operations Manager if the guest does not confirm the rules within 12 hours.",
      quote_fragments: ["If the guest does not confirm the rules within 12 hours, or mentions an event, send the booking to the Operations Manager"] })] }), "What happens to a flagged booking?", ["SOP07#3"]);
    expect(a.claims).toHaveLength(1);
    expect(buildSignOff(a)).toEqual([]);
  });
  it("a complementary relationship, a not-covered answer and an exception claim", () => {
    expect(buildSignOff(answer(out({ asks: [ask("a1", "early check-in")], relationships: [{ ask_id: "a1", type: "complementary", sources: [
      { handle: "S1", quote_fragments: ["Never send door codes earlier than 12:00 PM on the arrival day"] }, { handle: "S2", quote_fragments: ["only the Operations Manager can cancel"] }] }] }), "q", ["SOP01#3", "SOP07#3"]))).toEqual([]);
    expect(buildSignOff(answer(out({ asks: [ask("a1", "EV charging")], not_covered: [{ ask_id: "a1", reason: "absent", handle: null, quote_fragments: null }] }), "Does Bellview have EV charging?", ["SOP03#4"]))).toEqual([]);
    expect(buildSignOff(answer(out({ asks: [ask("a1", "cancel")], claims: [claim({ id: "c1", ask_id: "a1", handle: "S1", kind: "exception", text: "The VA never cancels on their own.", quote_fragments: ["The VA never cancels on their own"] })] }), "q", ["SOP05#3"]))).toEqual([]);
  });
  it("a not-covered status wins over everything else", () => {
    const a = answer(out({ asks: [ask("a1", "EV charging")], not_covered: [{ ask_id: "a1", reason: "absent", handle: null, quote_fragments: null }] }), "q", ["SOP03#4"]);
    expect(buildSignOff({ ...a, claims: [{ id: "c1", ask_id: "a1", kind: "authority", text: "x", handle: "S1", section_id: "s", section_key: "k", quote_fragments: [], actor: "Operations Manager", template_id: null }] })).toEqual([]);
  });
});
