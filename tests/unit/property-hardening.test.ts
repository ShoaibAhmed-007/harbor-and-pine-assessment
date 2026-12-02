import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { classifySection, makeEligibility } from "@/lib/rag/applicability";
import { buildPropertyScope, propertiesMentioned, propertyScopeConflict } from "@/lib/rag/scope";
import { segmentScopeConflict } from "@/lib/rag/segments";
import { scopeSection } from "@/lib/rag/sourcescope";
import { retrieve } from "@/lib/rag/retrieve";
import { runPipeline } from "@/lib/rag/pipeline";
import { clearNameMaskCache } from "@/lib/rag/masks";
import { verifyStage1 } from "@/lib/rag/verify";
import { getSources } from "@/lib/chat/sources";
import { handleChat } from "@/lib/chat/handler";
import { toClientAnswer } from "@/lib/chat/sanitize";
import { normalizeText } from "@/lib/rag/normalize";
import { propertyById } from "@/lib/shared/properties";
import type { ChatModel } from "@/lib/rag/generate";
import { DOOR_Q, doorCodeModel, fakeEmbedder, makeDeps, post } from "./chat-fixtures";
import { allSections, ask, claim, ctx, emptyOutput, nameMasks, section } from "./rag-fixtures";
import { idOf, makeCorpusClient } from "./corpus-client";
import { approveAll, scriptedVerifier } from "./verifier-fixtures";

// Hardening pass: aliases, adaptive candidate recall, value-level scope (D6b), scoped source cards. Real corpus text throughout.
beforeEach(() => clearNameMaskCache());
const scope = buildPropertyScope(allSections.map(({ s }) => s));
const N = (id: string) => normalizeText(propertyById(id)!.name);
const HL = N("harbor-loft"), OSC = N("oak-street-cottage"), BT = N("bellview-tower-1207"), RA = N("riverside-duplex-a"), RB = N("riverside-duplex-b");
const md = (key: string) => section(key).s.content_md;
const lineWith = (key: string, text: string) => { const l = md(key).split("\n").find((x) => x.includes(text)); if (!l) throw new Error(`no line with ${text} in ${key}`); return l; };
const mentioned = (text: string) => [...propertiesMentioned(text, scope)].sort();

describe("Task 1: shorthand used in the SOPs resolves, and nothing is invented", () => {
  it("'Bellview 1207' is Bellview Tower 1207; 'Riverside A & B', 'each Riverside unit' and a bare 'Riverside' are the Riverside group", () => {
    expect(mentioned("the Harbor Loft and Bellview 1207")).toEqual([BT, HL].sort());
    expect(mentioned("Riverside A & B")).toEqual([RA, RB]);
    expect(mentioned("Oak Street Cottage and each Riverside unit")).toEqual([OSC, RA, RB].sort());
    expect(mentioned("Riverside A and B")).toEqual([RA, RB]);
    expect(mentioned("Riverside A")).toEqual([RA]);                       // the specific unit still wins over the group
    expect(mentioned("Riverside Duplex B")).toEqual([RB]);
    expect(mentioned("Harbor & Pine Stays")).toEqual([]);                 // the company name is not a property (masked by the callers)
  });
  it.each([
    ["SOP02#5.2", "2.5 hours", [BT, HL, OSC, RA, RB].sort()],
    ["SOP09#2", "Devon", [OSC, RA, RB].sort()],
    ["SOP10#7", "Gutter clean", [OSC, RA, RB].sort()],
  ])("resolves the real line in %s (%s)", (key, needle, expected) => {
    expect(mentioned(lineWith(key, needle))).toEqual(expected);
  });
  it("does not turn the ambiguous SOP 07 section 4 wording into an applicability mapping: the section stays eligible for every property", () => {
    const line = lineWith("SOP07#4", "doorbell camera");
    expect(mentioned(line)).toEqual([OSC, RA, RB].sort());                // a mention (used only by claim scope checks) ...
    const ok = (p: string) => makeEligibility(propertyById(p)!.name, scope)({ heading: section("SOP07#4").s.heading, heading_path: section("SOP07#4").s.heading_path });
    for (const p of ["harbor-loft", "oak-street-cottage", "bellview-tower-1207", "riverside-duplex-a", "riverside-duplex-b"]) expect(ok(p)).toBe(true);   // ... never an exclusion
    expect(classifySection(section("SOP07#4").s, scope)).toMatchObject({ kind: "unstated", mixed: true });
  });
});

// ---- Task 2: adaptive candidate recall ----
const hit = (key: string, vr: number | null, fr: number | null) => ({ section_id: idOf(key), section_key: key, doc_key: key.split("#")[0], document_id: "d",
  rrf: (vr ? 1 / (60 + vr) : 0) + (fr ? 1 / (60 + fr) : 0), vec_rank: vr, fts_rank: fr, cosine: 0.6, lex_cov: 0.8 });
// A hybrid_search stand-in that honours k_vec / k_fts / k_out with the real fusion (RRF k = 60), over two ranked lists.
function rankedClient(vec: string[], fts: string[]) {
  const base = makeCorpusClient();
  const rpc = vi.fn(async (_n: string, a: { k_vec: number; k_fts: number; k_out: number }) => {
    const v = new Map(vec.slice(0, a.k_vec).map((k, i) => [k, i + 1])), f = new Map(fts.slice(0, a.k_fts).map((k, i) => [k, i + 1]));
    const keys = [...new Set([...v.keys(), ...f.keys()])];
    const rows = keys.map((k) => hit(k, v.get(k) ?? null, f.get(k) ?? null)).sort((x, y) => y.rrf - x.rrf || x.section_key.localeCompare(y.section_key));
    return { data: rows.slice(0, a.k_out), error: null };
  });
  return { rpc, client: { rpc, from: base.from } as unknown as SupabaseClient };
}
const allKeys = allSections.map(({ s }) => s.section_key).filter((k) => !k.endsWith("#0"));
const ineligibleFor = (name: string) => allKeys.filter((k) => !makeEligibility(name, scope)({ heading: section(k).s.heading, heading_path: section(k).s.heading_path }));
const eligibleKeys = (name: string) => allKeys.filter((k) => !ineligibleFor(name).includes(k));

describe("Task 2: adaptive candidate counts", () => {
  const HARBOR = propertyById("harbor-loft")!.name;
  const bad = ineligibleFor(HARBOR), good = eligibleKeys(HARBOR);
  const target = good[good.length - 1];
  const A = good.slice(0, 16), B = good.slice(16, 32);          // two disjoint lists of fillers
  const vec = [...bad, ...A, target], fts = [...bad, ...B, target];   // the target is at rank 22 in BOTH lists, behind the 5 ineligible sections
  const eligible = makeEligibility(HARBOR, scope);

  it("without the adjustment a relevant eligible section ranked just behind the excluded ones is lost (the problem)", async () => {
    const { client } = rankedClient(vec, fts);
    const r = await retrieve({ supabase: client, embedder: fakeEmbedder(), query: "x", eligible });
    expect(r.sections.map((s) => s.section_key)).not.toContain(target);
  });
  it("with the number of ineligible sections it is retrieved, first, exactly as over the eligible corpus; no ineligible section appears", async () => {
    const { client, rpc } = rankedClient(vec, fts);
    const r = await retrieve({ supabase: client, embedder: fakeEmbedder(), query: "x", eligible, ineligibleCount: bad.length });
    expect(bad).toHaveLength(5);
    expect(rpc.mock.calls[0][1]).toMatchObject({ k_vec: 25, k_fts: 25, k_out: 50 });
    const keys = r.sections.map((s) => s.section_key);
    expect(keys[0]).toBe(target);
    expect(keys).toHaveLength(12);                                          // the usual final limit
    for (const k of bad) expect(keys).not.toContain(k);
    // order among the remaining sections is the fused RRF order of the unscoped search
    const rrfs = r.rows.map((x) => x.rrf); expect(rrfs).toEqual([...rrfs].sort((a, b) => b - a));
  });
  it("All properties is unchanged: the original list lengths and no scope fields", async () => {
    const { client, rpc } = rankedClient(vec, fts);
    const r = await retrieve({ supabase: client, embedder: fakeEmbedder(), query: "x" });
    expect(rpc.mock.calls[0][1]).toMatchObject({ k_vec: 20, k_fts: 20, k_out: 12 });
    expect(r).not.toHaveProperty("excludedByScope");
  });
  it("the pipeline derives the count from the corpus headings (Harbor Loft 5, Oak Street 4) and leaves All properties alone", async () => {
    const run = async (property?: string) => {
      const c = makeCorpusClient({ directKeys: ["SOP01#3"] });
      const model: ChatModel = { model: "m", generate: vi.fn(async () => ({ text: JSON.stringify({ ...emptyOutput(), asks: [ask("a1", "earliest time a door code can be sent")], claims: [claim({ id: "c1", handle: "S1",
        text: "Door codes are never sent earlier than 12:00 PM on the arrival day.", quote_fragments: ["Never send door codes earlier than 12:00 PM on the arrival day"] })] }), promptTokens: 1, completionTokens: 1, latencyMs: 1, finishReason: "stop", refusal: null, model: "m" })) };
      await runPipeline({ question: DOOR_Q, ...(property ? { property } : {}) }, { supabase: c.client, embedder: fakeEmbedder(), model, verifier: scriptedVerifier(approveAll), tier2: { bandMaxSim: 0.45, maxTokens: 1 } });
      return c.rpc.mock.calls[0][1] as Record<string, number>;
    };
    expect(await run("harbor-loft")).toMatchObject({ k_vec: 20 + 5, k_fts: 20 + 5 });
    expect(await run("oak-street-cottage")).toMatchObject({ k_vec: 20 + 4, k_fts: 20 + 4 });
    expect(await run()).toMatchObject({ k_vec: 20, k_fts: 20, k_out: 12 });
  });
});

// ---- Task 3: value-level scope on the cases the audit demonstrated ----
const FLOOD = "under the kitchen sink at all properties except Bellview, where it is in the laundry closet";
const CLEANER = "**2.5 hours** for the Harbor Loft and Bellview 1207, **3 hours** for Oak Street Cottage and each Riverside unit";
const CHECKIN = "- Check-in: **4:00 PM** (Bellview Tower 1207: **3:00 PM**)";
const BAGDROP = "| Bag drop | Any time after 11:00 AM | Free | Bags left in the entry area only; guest may not stay inside |";
const drops = (sel: string, key: string, text: string, frag: string) =>
  propertyScopeConflict("q", text, [frag], scope, sel) || segmentScopeConflict({ claimText: text, fragments: [frag], contentMd: md(key), selected: sel, scope });

describe("Task 3: D6 is value-aware for the three written patterns in the SOPs", () => {
  it("the source lines are what the patterns assume (real SOP text)", () => {
    expect(md("SOP10#5")).toContain(FLOOD); expect(md("SOP02#5.2")).toContain(CLEANER); expect(md("SOP02#2")).toContain(CHECKIN); expect(md("SOP02#4.1")).toContain(BAGDROP);
  });
  it("SOP10#5 valve: the Bellview value is dropped for everyone else, the general value is dropped for Bellview", () => {
    for (const sel of [HL, OSC, RA, RB]) { expect(drops(sel, "SOP10#5", "The shut-off valve is in the laundry closet.", FLOOD)).toBe(true); expect(drops(sel, "SOP10#5", "The shut-off valve is under the kitchen sink.", FLOOD)).toBe(false); }
    expect(drops(BT, "SOP10#5", "The shut-off valve is in the laundry closet.", FLOOD)).toBe(false);
    expect(drops(BT, "SOP10#5", "The shut-off valve is under the kitchen sink.", FLOOD)).toBe(true);
  });
  it("SOP02#5.2 cleaner hours: each property keeps its own group's value, including both Riverside units through the shorthand", () => {
    for (const sel of [HL, BT]) { expect(drops(sel, "SOP02#5.2", "The cleaner needs at least 2.5 hours.", CLEANER)).toBe(false); expect(drops(sel, "SOP02#5.2", "The cleaner needs at least 3 hours.", CLEANER)).toBe(true); }
    for (const sel of [OSC, RA, RB]) { expect(drops(sel, "SOP02#5.2", "The cleaner needs at least 3 hours.", CLEANER)).toBe(false); expect(drops(sel, "SOP02#5.2", "The cleaner needs at least 2.5 hours.", CLEANER)).toBe(true); }
  });
  it("SOP02#2 check-in: 4:00 PM is the default for everyone except Bellview Tower 1207, whose value is 3:00 PM", () => {
    for (const sel of [HL, OSC, RA, RB]) { expect(drops(sel, "SOP02#2", "Check-in is 4:00 PM.", CHECKIN)).toBe(false); expect(drops(sel, "SOP02#2", "Check-in is 3:00 PM.", CHECKIN)).toBe(true); }
    expect(drops(BT, "SOP02#2", "Check-in is 3:00 PM.", CHECKIN)).toBe(false); expect(drops(BT, "SOP02#2", "Check-in is 4:00 PM.", CHECKIN)).toBe(true);
  });
  it("SOP02#4.1 bag drop: the SOP says Bellview Tower 1207 does not offer it, so the row is dropped for Bellview only", () => {
    expect(drops(BT, "SOP02#4.1", "Bag drop is free any time after 11:00 AM.", BAGDROP)).toBe(true);
    for (const sel of [HL, OSC, RA, RB]) expect(drops(sel, "SOP02#4.1", "Bag drop is free any time after 11:00 AM.", BAGDROP)).toBe(false);
  });
  it("the D6/D6b functions do not drop valid global claims: other lines of the same sections, and claims that state both values (the strict other-property rule at stage 1 rejects those; see property-strict.test.ts)", () => {
    const checkout = "- Check-out: **11:00 AM** (all properties)";
    for (const sel of [HL, BT, RA]) {
      expect(drops(sel, "SOP02#2", "Check-out is 11:00 AM at all properties.", checkout)).toBe(false);
      expect(drops(sel, "SOP10#5", "Show the guest the water shut-off valve.", lineWith("SOP10#5", "Flooding"))).toBe(false);
      expect(drops(sel, "SOP10#5", "Guests are told to leave the property when there is a gas smell.", lineWith("SOP10#5", "Gas smell"))).toBe(false);
      expect(drops(sel, "SOP02#5.2", "Ask the cleaner whether a 1:30 PM departure still leaves enough time.", CLEANER)).toBe(false);
    }
    expect(segmentScopeConflict({ claimText: "Check-in is 4:00 PM, or 3:00 PM at Bellview Tower 1207.", fragments: [CHECKIN], contentMd: md("SOP02#2"), selected: HL, scope })).toBe(false);
  });
  it("is wired into stage 1: the Bellview value is dropped with d6:segment_scope for Harbor Loft, kept for Bellview; All properties is untouched", () => {
    const out = (text: string, frag = FLOOD) => ({ ...emptyOutput(), asks: [ask("a1", "where is the shut-off valve")], claims: [claim({ id: "c1", handle: "S1", text, quote_fragments: [frag] })] });
    const run = (selected: string | null, text: string, frag?: string) => verifyStage1({ question: "Where is the shut-off valve?", context: ctx("SOP10#5"), nameMasks, propertyScope: scope, selectedProperty: selected, output: out(text, frag) });
    const laundry = "The shut-off valve is in the laundry closet.";
    const hl = run(HL, laundry);
    expect(hl.claims).toHaveLength(0); expect(hl.dropped.flatMap((d) => d.failed)).toContain("d6:segment_scope");
    expect(run(BT, laundry).claims).toHaveLength(1);
    expect(run(HL, "The shut-off valve is under the kitchen sink.").claims).toHaveLength(0);                       // the whole sentence names Bellview: rejected by the strict rule (see property-strict.test.ts)
    expect(run(HL, "The shut-off valve is under the kitchen sink.", "under the kitchen sink").claims).toHaveLength(1);   // a narrow quote with only the applicable span passes
    expect(run(null, laundry).claims).toHaveLength(1);
  });
  it("DOCUMENTED LIMITATION: SOP04#4 provider rows are implicitly not for Bellview (building-provided internet); no written pattern establishes it, so it is not enforced", () => {
    const row = lineWith("SOP04#4", "Red/orange light");
    expect(drops(BT, "SOP04#4", "Check the provider's outage page.", row)).toBe(false);
  });
});

// ---- Task 4: source cards ----
const filteredFor = (key: string, propertyId: string) => scopeSection(md(key), propertyById(propertyId)!.name, scope);
describe("Task 4: scoped source views", () => {
  it("a table of per-property rows is filtered line by line: the other rows go, every kept line is byte-identical to the SOP", () => {
    for (const [key, own, others] of [["SOP08#2", "Oak Street Cottage", ["The Harbor Loft", "Bellview Tower 1207", "Riverside Duplex A", "Riverside Duplex B"]], ["SOP04#2", "Bellview1207", ["HarborLoft_Guest", "OakCottage", "Riverside_A"]]] as const) {
      const r = filteredFor(key, key === "SOP08#2" ? "oak-street-cottage" : "bellview-tower-1207");
      expect(r.expansion).toBe("filtered"); expect(r.hidden_rows).toBe(4);
      expect(r.content_md).toContain(own); for (const o of others) expect(r.content_md).not.toContain(o);
      const original = md(key).split("\n"); let at = -1;
      for (const line of r.content_md.split("\n")) { const i = original.indexOf(line, at + 1); expect(i, `unmodified line ${line}`).toBeGreaterThan(at); at = i; }
      expect(r.content_md).toContain("| Property |");   // header and separator row kept
    }
  });
  it.each([["SOP01#2", "harbor-loft", 4], ["SOP05#5.1", "harbor-loft", 2], ["SOP09#4", "riverside-duplex-a", 4], ["SOP10#7", "harbor-loft", 1], ["SOP08#6", "oak-street-cottage", 1], ["SOP08#7", "oak-street-cottage", 1], ["SOP06#5", "harbor-loft", 1], ["SOP03#4", "oak-street-cottage", 2]])(
    "%s for %s hides %i line(s) and may be expanded in filtered form", (key, prop, hidden) => {
      const r = filteredFor(key, prop);
      expect(r).toMatchObject({ expansion: "filtered", hidden_rows: hidden });
      expect(r.content_md.length).toBeLessThan(md(key).length);
    });
  it("a section whose other-property content sits inside a shared line, a roster or a per-group value cannot be filtered safely: expansion is disabled", () => {
    for (const [key, prop] of [["SOP02#5.2", "harbor-loft"], ["SOP10#5", "harbor-loft"], ["SOP02#2", "harbor-loft"], ["SOP09#2", "harbor-loft"], ["SOP01#6", "harbor-loft"], ["SOP02#4.1", "harbor-loft"], ["SOP07#4", "harbor-loft"], ["SOP03#4", "bellview-tower-1207"]] as const) {
      const r = filteredFor(key, prop);
      expect(r, `${key} for ${prop}`).toMatchObject({ expansion: "disabled", content_md: "" });
    }
  });
  it("a section that names only the selected property, and every global section, is shown unchanged", () => {
    expect(filteredFor("SOP10#5", "bellview-tower-1207")).toMatchObject({ expansion: "full", content_md: md("SOP10#5") });
    expect(filteredFor("SOP01#6", "oak-street-cottage")).toMatchObject({ expansion: "full", content_md: md("SOP01#6") });
    expect(filteredFor("SOP03#3.4", "riverside-duplex-a")).toMatchObject({ expansion: "full" });   // heading names both units; per-unit lines inside are NOT separable (documented)
    for (const k of ["SOP05#2", "SOP01#3", "SOP04#3", "SOP09#5"]) for (const p of ["harbor-loft", "riverside-duplex-b"]) expect(filteredFor(k, p)).toMatchObject({ expansion: "full", content_md: md(k) });
  });
  it("getSources: the request's property (not any UI state) selects the view; without a property nothing changes; templates for other properties are dropped", async () => {
    const c = makeCorpusClient().client;
    const ids = [idOf("SOP08#2"), idOf("SOP02#5.2"), idOf("SOP05#2")];
    const plain = await getSources(c, ids);
    expect(plain.every((s) => s.scope === undefined)).toBe(true);
    expect(plain.find((s) => s.section_key === "SOP08#2")!.content_md).toBe(md("SOP08#2"));
    const scoped = await getSources(c, ids, "oak-street-cottage");
    const by = (k: string) => scoped.find((s) => s.section_key === k)!;
    expect(by("SOP08#2").scope).toEqual({ property: "oak-street-cottage", expansion: "filtered", hidden_rows: 4 });
    expect(by("SOP08#2").content_md).not.toContain("Riverside Duplex B");
    expect(by("SOP02#5.2").scope).toMatchObject({ expansion: "disabled" }); expect(by("SOP02#5.2").content_md).toBe("");
    expect(by("SOP05#2").scope).toMatchObject({ expansion: "full" });
    expect((await getSources(c, ids, "all")).every((s) => s.scope === undefined)).toBe(true);
  });
  it("the property an answer was generated under is stored with the answer JSON, survives sanitising, and is absent for All properties and for unknown values", async () => {
    const a = { ...emptyOutput(), asks: [ask("a1", "x")], claims: [], relationships: [], not_covered: [], status: "not_covered" as const, asker_role_claim: false };
    expect(toClientAnswer({ ...a, property_scope: "harbor-loft" })).toMatchObject({ property_scope: "harbor-loft" });
    expect(toClientAnswer(a)).not.toHaveProperty("property_scope");
    expect(toClientAnswer({ ...a, property_scope: "all" })).not.toHaveProperty("property_scope");
    expect(toClientAnswer({ ...a, property_scope: "<script>" })).not.toHaveProperty("property_scope");
    const scopedDeps = makeDeps({ model: doorCodeModel() });
    const res = await handleChat(post({ question: DOOR_Q, property: "harbor-loft" }), scopedDeps.deps);
    expect(res.status).toBe(200);
    const stored = (scopedDeps.admin.rpc.mock.calls.find(([n]) => n === "finish_turn")![1] as { payload: { answer: Record<string, unknown> } }).payload.answer;
    expect(stored.property_scope).toBe("harbor-loft");
    expect(((await res.json()) as { message: { answer: Record<string, unknown> } }).message.answer.property_scope).toBe("harbor-loft");
    const plain = makeDeps({ model: doorCodeModel() });
    await handleChat(post({ question: DOOR_Q }), plain.deps);
    expect((plain.admin.rpc.mock.calls.find(([n]) => n === "finish_turn")![1] as { payload: { answer: Record<string, unknown> } }).payload.answer).not.toHaveProperty("property_scope");
  });
});
