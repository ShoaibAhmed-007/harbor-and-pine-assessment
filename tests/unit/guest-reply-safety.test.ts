import { describe, expect, it } from "vitest";
import { buildGuestReply, type DraftContext } from "@/lib/shared/guest-reply";
import { PROPERTIES } from "@/lib/shared/properties";
import type { ModelOutput } from "@/lib/rag/schema";
import type { UiAnswer } from "@/lib/shared/types";
import { assistantMessage } from "../ui/helpers";
import { ask, claim, emptyOutput, section } from "./rag-fixtures";

// M6: a draft never carries another property's row, mixed-property table text or a property-dependent value; unsafe claims are omitted, never edited.
const out = (o: Partial<ModelOutput>): ModelOutput => ({ ...emptyOutput(), ...o });
const ctxFor = (...keys: string[]): DraftContext => ({ sections: Object.fromEntries(keys.map((k) => [`id-${k}`, { heading_path: section(k).s.heading_path, content_md: section(k).s.content_md }])) });
const lines = (key: string) => section(key).s.content_md.split("\n");
const tableRow = (key: string, first: string) => lines(key).find((l) => l.startsWith("|") && l.replace(/[*|]/g, "").trim().startsWith(first))!;
const header = (key: string) => lines(key).find((l) => l.startsWith("|"))!;
const draftOf = (r: ReturnType<typeof buildGuestReply>) => { if (r.kind !== "draft") throw new Error(`expected a draft, got ${JSON.stringify(r)}`); return r; };
const NAMES = PROPERTIES.filter((p) => p.id !== "all").map((p) => p.name);

// ---- the deposit table (SOP 05 section 2): rows are about booking types, not properties ----
const depositClaims = [
  { id: "c1", name: "Direct booking (our website)", text: "Direct booking (our website): $300." },
  { id: "c2", name: "Direct booking with a pet", text: "Direct booking with a pet (SOP 08): $450." },
].map(({ id, name, text }) => claim({ id, ask_id: "a1", handle: "S1", text, quote_fragments: [header("SOP05#2"), tableRow("SOP05#2", name)] }));
const deposit = (property?: string): UiAnswer => { const a = assistantMessage(out({ asks: [ask("a1", "deposit amounts")], claims: depositClaims }), "What deposit applies?", ["SOP05#2"]).answer!; return property ? { ...a, property_scope: property } : a; };

describe("deposit table (no property in any row)", () => {
  it("is demonstrably safe: kept verbatim, for All properties and for a scoped answer, with nothing omitted", () => {
    for (const property of [undefined, "harbor-loft", "riverside-duplex-b"]) {
      const a = deposit(property);
      expect(a.claims).toHaveLength(2);
      const r = draftOf(buildGuestReply(a, ctxFor("SOP05#2")));
      for (const c of a.claims) expect(r.text).toContain(c.text);
      expect(r).toMatchObject({ omittedForProperty: 0 });
      expect(r.notes.join(" ")).not.toMatch(/review the source/);
    }
  });
});

// ---- the pet policy table (SOP 08 section 2): one row per property ----
const petClaim = (id: string, name: string) => { const cells = tableRow("SOP08#2", name).split("|").map((c) => c.replace(/\*/g, "").trim()).filter(Boolean);
  return claim({ id, ask_id: "a1", handle: "S1", text: `${cells[0]}: ${cells[1]}. ${cells[2]}`, quote_fragments: [header("SOP08#2"), tableRow("SOP08#2", name)] }); };
const petAnswer = (names: string[], property?: string, extra: ModelOutput["claims"] = []): UiAnswer => {
  const a = assistantMessage(out({ asks: [ask("a1", "which properties allow pets")], claims: [...names.map((n, i) => petClaim(`p${i}`, n)), ...extra] }), "Which properties allow pets?", ["SOP08#2", "SOP08#3"]).answer!;
  return property ? { ...a, property_scope: property } : a;
};

describe("pet-policy table (one row per property)", () => {
  it("All properties: every per-property row is omitted (a draft goes to a guest of unknown property), with an explicit review note", () => {
    const a = petAnswer(["Oak Street Cottage", "Riverside Duplex A", "The Harbor Loft"]);
    expect(a.claims).toHaveLength(3);
    expect(buildGuestReply(a, ctxFor("SOP08#2", "SOP08#3"))).toEqual({ kind: "none", reason: "needs_review" });
  });
  it("scoped to one property: only that property's own row survives, verbatim; the others are omitted and counted", () => {
    const a = petAnswer(["Oak Street Cottage", "Riverside Duplex A", "The Harbor Loft"], "oak-street-cottage");
    const r = draftOf(buildGuestReply(a, ctxFor("SOP08#2", "SOP08#3")));
    expect(r.text).toContain(a.claims[0].text);
    for (const other of ["Riverside Duplex A", "The Harbor Loft"]) expect(r.text).not.toContain(other);
    expect(r.omittedForProperty).toBe(2);
    expect(r.notes.join(" ")).toContain("Staff must review the source before sending.");
    expect(r.scopeLabel).toBe("Oak Street Cottage");
  });
  it("a row that does not belong to the answer's property can never reach its draft: for each of the five properties, no other property's name appears", () => {
    const all = ["Oak Street Cottage", "Riverside Duplex A", "The Harbor Loft", "Bellview Tower 1207", "Riverside Duplex B"];
    for (const p of PROPERTIES.filter((x) => x.id !== "all")) {
      const a = petAnswer(all, p.id);
      const out2 = buildGuestReply(a, ctxFor("SOP08#2", "SOP08#3"));
      const text = out2.kind === "draft" ? out2.text : "";
      for (const n of NAMES.filter((n) => n !== p.name)) expect(text, `${p.id} draft must not name ${n}`).not.toContain(n);
      if (out2.kind === "draft") expect(text).toContain(p.name);
    }
  });
  it("a claim that merges several properties' rows in one statement is omitted for a scoped answer and for All properties", () => {
    const a = petAnswer(["Oak Street Cottage"], "oak-street-cottage");
    const merged = { ...a, claims: [{ ...a.claims[0], text: "Oak Street Cottage: dogs only. Riverside Duplex A: dogs only." }] };
    expect(buildGuestReply(merged, ctxFor("SOP08#2"))).toEqual({ kind: "none", reason: "needs_review" });
    expect(buildGuestReply({ ...merged, property_scope: undefined }, ctxFor("SOP08#2"))).toEqual({ kind: "none", reason: "needs_review" });
  });
});

describe("other ways a statement is tied to a property", () => {
  const one = (key: string, text: string, fragment: string, property?: string): UiAnswer => {
    const a = assistantMessage(out({ asks: [ask("a1", "question")], claims: [claim({ id: "c1", ask_id: "a1", handle: "S1", text, quote_fragments: [fragment] })] }), "question", [key]).answer!;
    return property ? { ...a, property_scope: property } : a;
  };
  it("a statement from a section whose heading is for one property is withheld from an All-properties draft and kept for that property", () => {
    const cars = "Only **one car** is allowed per booking.";
    const a = one("SOP03#3.3", "Only one car is allowed per booking.", lines("SOP03#3.3").find((l) => l.includes("one car"))!.replace(/^- /, ""));
    expect(a.claims).toHaveLength(1);
    expect(cars).toContain("one car");
    expect(buildGuestReply(a, ctxFor("SOP03#3.3"))).toEqual({ kind: "none", reason: "needs_review" });
    expect(draftOf(buildGuestReply({ ...a, property_scope: "bellview-tower-1207" }, ctxFor("SOP03#3.3"))).text).toContain("Only one car is allowed per booking.");
  });
  it("a value that depends on the property inside one shared line (SOP 10 valve) is withheld from an All-properties draft, kept for a scoped answer", () => {
    const frag = "under the kitchen sink at all properties except Bellview, where it is in the laundry closet";
    const a = one("SOP10#5", "The shut-off valve is under the kitchen sink.", frag);
    expect(buildGuestReply(a, ctxFor("SOP10#5"))).toEqual({ kind: "none", reason: "needs_review" });
    expect(draftOf(buildGuestReply({ ...a, property_scope: "harbor-loft" }, ctxFor("SOP10#5"))).text).toContain("under the kitchen sink");
  });
  it("a row the SOP says a property does not offer (bag drop) is withheld from an All-properties draft", () => {
    const row = tableRow("SOP02#4.1", "Bag drop");
    const a = one("SOP02#4.1", "Bag drop is free any time after 11:00 AM.", row);
    expect(a.claims).toHaveLength(1);
    expect(buildGuestReply(a, ctxFor("SOP02#4.1"))).toEqual({ kind: "none", reason: "needs_review" });
  });
  it("a cited section that cannot be checked (not loaded, or its text withheld) is never assumed safe", () => {
    const a = one("SOP01#3", "Door codes are never sent earlier than 12:00 PM on the arrival day.", "Never send door codes earlier than 12:00 PM on the arrival day");
    expect(buildGuestReply(a, { sections: {} })).toEqual({ kind: "none", reason: "needs_review" });
    expect(buildGuestReply(a, { sections: { "id-SOP01#3": { heading_path: section("SOP01#3").s.heading_path, content_md: null } } })).toEqual({ kind: "none", reason: "needs_review" });
    expect(draftOf(buildGuestReply(a, ctxFor("SOP01#3"))).omittedForProperty).toBe(0);          // checked and safe
  });
  it("safe claims are preserved next to omitted ones, and the omission is explained", () => {
    const a = petAnswer(["Oak Street Cottage", "Riverside Duplex A"], undefined, [claim({ id: "c9", ask_id: "a1", handle: "S1", text: "No other animals (birds, reptiles, rabbits, etc.) at any property.", quote_fragments: ["No other animals (birds, reptiles, rabbits, etc.) at any property."] })]);
    const r = draftOf(buildGuestReply(a, ctxFor("SOP08#2", "SOP08#3")));
    expect(r.text).toContain("No other animals (birds, reptiles, rabbits, etc.) at any property.");     // the safe statement is kept, verbatim
    expect(r.text).not.toContain("Oak Street Cottage"); expect(r.text).not.toContain("Riverside Duplex A");
    expect(r.omittedForProperty).toBe(2);
    expect(r.notes.join(" ")).toContain("Staff must review the source before sending.");
  });
});
