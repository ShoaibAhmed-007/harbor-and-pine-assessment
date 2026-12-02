import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { classifySection, isEligible, makeEligibility, type Applicability } from "@/lib/rag/applicability";
import { buildPropertyScope } from "@/lib/rag/scope";
import { fetchCorpusContext, retrieve } from "@/lib/rag/retrieve";
import { runPipeline, type PipelineOutcome } from "@/lib/rag/pipeline";
import { clearNameMaskCache } from "@/lib/rag/masks";
import { verifyStage1 } from "@/lib/rag/verify";
import { normalizeText } from "@/lib/rag/normalize";
import { ChatRequestSchema } from "@/lib/chat/schemas";
import { handleChat } from "@/lib/chat/handler";
import { PROPERTIES, PROPERTY_IDS, propertyById } from "@/lib/shared/properties";
import { ATMOSPHERES } from "@/lib/ui/atmospheres";
import type { ChatModel, ModelCallResult } from "@/lib/rag/generate";
import type { ModelOutput } from "@/lib/rag/schema";
import { DOOR_Q, fakeEmbedder, makeDeps, post } from "./chat-fixtures";
import { allSections, ask, claim, ctx, emptyOutput, nameMasks, section } from "./rag-fixtures";
import { idOf, makeCorpusClient } from "./corpus-client";
import { approveAll, scriptedVerifier } from "./verifier-fixtures";

// Property-scoped retrieval, tested against the REAL parsed corpus (sops/). Section applicability comes from each section's own headings
// (lib/rag/applicability.ts). The corpus has per-property subsections only in SOP 03 (3.1 to 3.4); where a test needs a section exclusive to
// a property the corpus does not have (a Riverside Duplex B only section), a synthetic section is added and labelled as such.
beforeEach(() => clearNameMaskCache());

const scope = buildPropertyScope(allSections.map(({ s }) => s));
const SCOPED = PROPERTIES.filter((p) => p.id !== "all");
const eligibleFor = (name: string) => makeEligibility(name, scope);
const NAME = (id: string) => propertyById(id)!.name;
const HARBOR = NAME("harbor-loft"), OAK = NAME("oak-street-cottage"), BELLVIEW = NAME("bellview-tower-1207"), RIV_A = NAME("riverside-duplex-a"), RIV_B = NAME("riverside-duplex-b");
const sectionText = (key: string) => { const { s } = section(key); return { heading: s.heading, heading_path: s.heading_path, content_md: s.content_md }; };
const keysFor = (name: string) => allSections.map(({ s }) => s).filter((s) => eligibleFor(name)(s)).map((s) => s.section_key);
const classify = (key: string): Applicability => classifySection(sectionText(key), scope);
const excludedFor = (name: string) => allSections.map(({ s }) => s.section_key).filter((k) => !keysFor(name).includes(k));
const noneOf = (got: string[], banned: string[]) => { for (const k of got) expect(banned, `${k} must not reach the context`).not.toContain(k); };

describe("canonical property list", () => {
  it("every property name is a property the real corpus lists, and the list matches what the interface offers", () => {
    for (const p of SCOPED) expect(scope.names).toContain(normalizeText(p.name));
    expect(SCOPED).toHaveLength(scope.names.length);
    expect(PROPERTY_IDS[0]).toBe("all");
    expect(ATMOSPHERES.map((a) => a.property).sort()).toEqual(PROPERTIES.map((p) => p.id).sort());
  });
});

describe("applicability is read from the corpus's own headings", () => {
  it("classifies the per-property parking subsections of SOP 03 by heading, and a heading naming two properties as multi-property", () => {
    expect(classify("SOP03#3.1")).toMatchObject({ kind: "specific", properties: [normalizeText(HARBOR)] });
    expect(classify("SOP03#3.2")).toMatchObject({ kind: "specific", properties: [normalizeText(OAK)] });
    expect(classify("SOP03#3.3")).toMatchObject({ kind: "specific", properties: [normalizeText(BELLVIEW)] });
    expect(classify("SOP03#3.4")).toMatchObject({ kind: "multi", properties: [normalizeText(RIV_A), normalizeText(RIV_B)].sort() });
  });
  it("classifies per-property subsections in other SOPs too (SOP 01 door-code extras), and headings that say all/every property as shared", () => {
    expect(classify("SOP01#4/bellview-tower-1207-extra-step")).toMatchObject({ kind: "specific", properties: [normalizeText(BELLVIEW)] });
    expect(classify("SOP01#4/oak-street-cottage-backup")).toMatchObject({ kind: "specific", properties: [normalizeText(OAK)] });
    expect(classify("SOP03#2").kind).toBe("explicit_all");        // "2. General rules (all properties)"
    expect(classify("SOP07#2").kind).toBe("explicit_all");        // "2. The house rules (same for every property)"
  });
  it("leaves a general section that merely contains a property clause eligible for everyone (flagged mixed, never hidden)", () => {
    const a = classify("SOP01#6");                                         // door problems: one row says "For Oak Street Cottage give the backup lockbox code"
    expect(a).toMatchObject({ kind: "unstated", mixed: true });
    for (const p of SCOPED) expect(eligibleFor(p.name)(sectionText("SOP01#6"))).toBe(true);
  });
  it("the real corpus classifies as documented in docs/PROPERTY_SCOPING.md (99 sections)", () => {
    const all = allSections.map(({ s }) => classify(s.section_key));
    const count = (k: string) => all.filter((a) => a.kind === k).length;
    expect({ specific: count("specific"), multi: count("multi"), explicit_all: count("explicit_all"), unstated: count("unstated") }).toEqual({ specific: 5, multi: 1, explicit_all: 2, unstated: 91 });
    expect(all.filter((a) => a.mixed)).toHaveLength(19);
    expect(all).toHaveLength(99);
  });
  it("never treats the company name as a property (Harbor & Pine Stays is not The Harbor Loft)", () => {
    expect(classifySection({ heading: "4. Contact Harbor & Pine Stays", heading_path: ["SOP", "4. Contact Harbor & Pine Stays"], content_md: "Thank you, Harbor & Pine Stays." }, scope))
      .toMatchObject({ kind: "unstated", mixed: false });
  });
  it("shared sections stay eligible for every property: every real section with no scoping heading is available to all five", () => {
    const shared = allSections.map(({ s }) => s).filter((s) => classify(s.section_key).kind === "unstated" || classify(s.section_key).kind === "explicit_all");
    expect(shared.length).toBe(93);
    for (const p of SCOPED) { const ok = eligibleFor(p.name); for (const s of shared) expect(ok(s), `${s.section_key} for ${p.name}`).toBe(true); }
  });
  it("an explicit all-properties heading is eligible for every property", () => {
    const a = classifySection({ heading: "9. Rules for all properties", heading_path: ["SOP", "9. Rules for all properties"], content_md: "x" }, scope);
    expect(a.kind).toBe("explicit_all");
    for (const p of SCOPED) expect(isEligible(a, normalizeText(p.name))).toBe(true);
  });
  it("is deterministic and fails closed for an unknown property name (scoped sections excluded, shared ones kept)", () => {
    const ok = eligibleFor("A Property The Corpus Does Not List");
    expect(ok(sectionText("SOP03#3.2"))).toBe(false);
    expect(ok(sectionText("SOP01#3"))).toBe(true);
    expect(classify("SOP03#3.2")).toEqual(classify("SOP03#3.2"));
  });
  it("a property's own sections are available to it and to no other single-property scope", () => {
    expect(keysFor(OAK)).toContain("SOP03#3.2");  expect(keysFor(OAK)).not.toContain("SOP03#3.3");
    expect(keysFor(BELLVIEW)).toContain("SOP03#3.3"); expect(keysFor(BELLVIEW)).not.toContain("SOP03#3.2");
    expect(keysFor(HARBOR)).toContain("SOP03#3.1"); expect(keysFor(HARBOR)).not.toContain("SOP03#3.4");
    for (const n of [RIV_A, RIV_B]) { expect(keysFor(n)).toContain("SOP03#3.4"); expect(keysFor(n)).not.toContain("SOP03#3.1"); }
  });
});

// ---- retrieval through the real retrieve() / pipeline ----
const KEYS = ["SOP01#3", "SOP03#3.1", "SOP03#3.2", "SOP03#3.3", "SOP03#3.4", "SOP02#2"];
const keysOf = (r: { sections: { section_key: string }[] }) => r.sections.map((s) => s.section_key);
const retrieveFor = (name: string | null, directKeys = KEYS, expand = false) => {
  const c = makeCorpusClient({ directKeys });
  return retrieve({ supabase: c.client, embedder: fakeEmbedder(), query: "parking rules", expand, ...(name ? { eligible: eligibleFor(name) } : {}) }).then((r) => ({ r, c }));
};

describe("retrieval", () => {
  it("All properties preserves the existing behaviour exactly: the original hybrid_search call, no filtering, the same sections in the same order", async () => {
    const { r, c } = await retrieveFor(null);
    expect(keysOf(r)).toEqual(KEYS);
    expect(c.rpc).toHaveBeenCalledTimes(1);
    expect(c.rpc.mock.calls[0][1]).toMatchObject({ k_vec: 20, k_fts: 20, k_out: 12 });
    expect(r).not.toHaveProperty("excludedByScope");
  });
  it.each([[HARBOR, ["SOP03#3.1"], ["SOP03#3.2", "SOP03#3.3", "SOP03#3.4"]], [OAK, ["SOP03#3.2"], ["SOP03#3.1", "SOP03#3.3", "SOP03#3.4"]],
    [BELLVIEW, ["SOP03#3.3"], ["SOP03#3.1", "SOP03#3.2", "SOP03#3.4"]], [RIV_A, ["SOP03#3.4"], ["SOP03#3.1", "SOP03#3.2", "SOP03#3.3"]],
    [RIV_B, ["SOP03#3.4"], ["SOP03#3.1", "SOP03#3.2", "SOP03#3.3"]]])("%s retrieves its own sections and shared ones, never another property's", async (name, own, other) => {
    const { r } = await retrieveFor(name);
    const got = keysOf(r);
    for (const k of own) expect(got).toContain(k);
    for (const k of other) expect(got).not.toContain(k);
    expect(got).toContain("SOP01#3"); expect(got).toContain("SOP02#2");          // shared sections stay
    expect(got.filter((k) => KEYS.includes(k))).toEqual(KEYS.filter((k) => got.includes(k)));   // original ranking order preserved
    expect(r.excludedByScope).toBe(3);
    expect(r.handleMap.size).toBe(got.length);
    expect(got.map((_, i) => `S${i + 1}`)).toEqual(r.sections.map((s) => s.handle));
  });
  it("asks hybrid_search for every fused candidate, then cuts back to the usual 12", async () => {
    const { r, c } = await retrieveFor(OAK);
    expect(c.rpc.mock.calls[0][1]).toMatchObject({ k_out: 40 });
    expect(r.rows.length).toBeLessThanOrEqual(12);
  });
  it("the confidence gate sees only eligible rows: content that exists only for another property cannot keep it open", async () => {
    const only = await retrieveFor(OAK, ["SOP03#3.3"]);                      // the only hit is Bellview's section
    expect(only.r.lowConfidence).toBe(true); expect(only.r.sections).toEqual([]);
    const all = await retrieveFor(null, ["SOP03#3.3"]);
    expect(all.r.lowConfidence).toBe(false);
  });
  it("two Riverside units: Duplex A cannot retrieve a Duplex B-exclusive section and Duplex B cannot retrieve a Duplex A-exclusive one (synthetic sections)", async () => {
    // The corpus has no section exclusive to one Riverside unit, so two synthetic sections (headings only) are added to the real SOP01#3.
    const synth = [{ key: "SYN#A", heading: "2.1 Riverside Duplex A (Unit A)" }, { key: "SYN#B", heading: "2.2 Riverside Duplex B (Unit B)" }];
    const real = makeCorpusClient({ directKeys: ["SOP01#3"] });
    const sop01 = ((await real.client.from("sop_sections").select("*").in("id", [idOf("SOP01#3")])) as unknown as { data: { id: string }[] }).data;
    const rows = synth.map((x) => ({ id: `id-${x.key}`, section_key: x.key, part: 1, numbering: null, heading: x.heading, heading_path: ["SYN: synthetic fixture", "2. Units", x.heading],
      content_md: `Synthetic text for ${x.heading}.`, template_ids: [], xrefs: [], sop_documents: { doc_key: "SYN", title: "Synthetic", owner: null, last_reviewed: null, version: 1 } }));
    const hits = ["SOP01#3", ...synth.map((x) => x.key)].map((k, i) => ({ section_id: k.startsWith("SYN") ? `id-${k}` : idOf(k), section_key: k, doc_key: k.split("#")[0],
      document_id: "d", rrf: 1 / (61 + i), vec_rank: i + 1, fts_rank: i + 1, cosine: 0.6, lex_cov: 0.8 }));
    const client = { rpc: vi.fn(async () => ({ data: hits, error: null })),
      from: () => ({ select: () => ({ in: (_c: string, ids: string[]) => Promise.resolve({ data: [...rows, ...sop01].filter((r) => ids.includes(r.id)), error: null }) }) }) } as unknown as SupabaseClient;
    const keysFor = async (name: string) => keysOf(await retrieve({ supabase: client, embedder: fakeEmbedder(), query: "x", eligible: eligibleFor(name) }));
    expect(await keysFor(RIV_A)).toEqual(["SOP01#3", "SYN#A"]);
    expect(await keysFor(RIV_B)).toEqual(["SOP01#3", "SYN#B"]);
    expect(await keysFor(HARBOR)).toEqual(["SOP01#3"]);
  });
  it("a section whose heading names several properties is available to each of them and to no other", async () => {
    for (const n of [RIV_A, RIV_B]) expect(keysOf((await retrieveFor(n)).r)).toContain("SOP03#3.4");
    for (const n of [HARBOR, OAK, BELLVIEW]) expect(keysOf((await retrieveFor(n)).r)).not.toContain("SOP03#3.4");
  });
  it("cross-reference expansion cannot add another property's section, and an excluded section does not use up an expansion slot", async () => {
    // SOP01#3 carries a document-level reference to SOP 03. The document-level search returns Bellview's section first, then Oak's.
    const base = makeCorpusClient({ directKeys: ["SOP01#3"] });
    const doc = ["SOP03#3.3", "SOP03#3.2"].map((k, i) => ({ section_id: idOf(k), section_key: k, doc_key: "SOP03", document_id: "d", rrf: 1 / (61 + i), vec_rank: i + 1, fts_rank: i + 1, cosine: 0.5, lex_cov: 0.8 }));
    const rpc = vi.fn(async (n: string, a: { doc_keys?: string[] | null }) => (a.doc_keys ? { data: doc, error: null } : base.rpc(n, a)));
    const client = { rpc, from: base.from } as unknown as SupabaseClient;
    const oak = await retrieve({ supabase: client, embedder: fakeEmbedder(), query: "parking", expand: true, eligible: eligibleFor(OAK) });
    expect(keysOf(oak)).toContain("SOP03#3.2"); expect(keysOf(oak)).not.toContain("SOP03#3.3");
    const harbor = await retrieve({ supabase: client, embedder: fakeEmbedder(), query: "parking", expand: true, eligible: eligibleFor(HARBOR) });
    expect(keysOf(harbor)).not.toContain("SOP03#3.3"); expect(keysOf(harbor)).not.toContain("SOP03#3.2");   // Harbor Loft gets neither
    noneOf(keysOf(harbor), excludedFor(HARBOR));
    const unscoped = await retrieve({ supabase: client, embedder: fakeEmbedder(), query: "parking", expand: true });
    expect(keysOf(unscoped)).toContain("SOP03#3.3");                                                  // All properties: unchanged
  });
  it("the tier 2 corpus context excludes other properties' sections and renumbers its handles", async () => {
    const c = makeCorpusClient();
    const t2 = await fetchCorpusContext(c.client, eligibleFor(OAK));
    const keys = t2.sections.map((s) => s.section_key);
    expect(keys).toContain("SOP03#3.2"); for (const k of ["SOP03#3.1", "SOP03#3.3", "SOP03#3.4"]) expect(keys).not.toContain(k);
    expect(t2.sections.map((s) => s.handle)).toEqual(keys.map((_, i) => `S${i + 1}`));
    const full = await fetchCorpusContext(c.client);
    expect(full.sections.map((s) => s.section_key).filter((k) => !keys.includes(k)).sort()).toEqual(excludedFor(OAK).filter((k) => !k.endsWith("#0")).sort());
  });
});

// ---- the pipeline: regeneration, verifier, citations, conflicts ----
const SPAN = "earliest time a door code can be sent";
const out = (over: Partial<ModelOutput>): ModelOutput => ({ ...emptyOutput(), asks: [ask("a1", SPAN)], ...over });
const base: ModelCallResult = { text: "", promptTokens: 100, completionTokens: 30, latencyMs: 10, finishReason: "stop", refusal: null, model: "scripted-chat" };
function seqModel(...steps: ModelOutput[]): ChatModel & { generate: ReturnType<typeof vi.fn> } {
  let i = 0;
  return { model: "scripted-chat", generate: vi.fn(async () => { const s = steps[i++]; if (!s) throw new Error("unexpected extra answer call"); return { ...base, text: JSON.stringify(s) }; }) };
}
const doorOk = claim({ id: "c1", handle: "S1", text: "Door codes are never sent earlier than 12:00 PM on the arrival day.", quote_fragments: ["Never send door codes earlier than 12:00 PM on the arrival day"] });
const doorBad = claim({ id: "c1", handle: "S1", text: "Door codes are never sent earlier than 1:00 PM on the arrival day.", quote_fragments: ["Never send door codes earlier than 12:00 PM on the arrival day"] });
const run = (model: ChatModel, o: { property?: string; keys?: string[]; verifier?: ReturnType<typeof scriptedVerifier>; tier2Max?: number } = {}) =>
  runPipeline({ question: DOOR_Q, ...(o.property ? { property: o.property } : {}) }, { supabase: makeCorpusClient({ directKeys: o.keys ?? ["SOP01#3", "SOP03#3.2", "SOP03#3.3"] }).client,
    embedder: fakeEmbedder(), model, verifier: o.verifier ?? scriptedVerifier(approveAll), tier2: { bandMaxSim: 0.45, maxTokens: o.tier2Max ?? 1 } });
const answerOf = (o: PipelineOutcome) => { if (o.kind !== "answer") throw new Error(`expected an answer, got ${o.stage}:${o.code}`); return o; };
const promptKeys = (m: { generate: ReturnType<typeof vi.fn> }, call: number) => [...String((m.generate.mock.calls[call][0] as { user: string }).user).matchAll(/key='([^']+)'/g)].map((x) => x[1]);

describe("the pipeline", () => {
  it("a missing or 'all' property is the original pipeline: all retrieved sections reach the model", async () => {
    for (const property of [undefined, "all"]) {
      const m = seqModel(out({ claims: [doorOk] }));
      const o = answerOf(await run(m, { property }));
      expect(promptKeys(m, 0).slice(0, 3)).toEqual(["SOP01#3", "SOP03#3.2", "SOP03#3.3"]);     // nothing removed, original order
      expect(o.answer.status).toBe("answered");
    }
  });
  it("a scoped request sends the model only eligible sections, and the handle map used for verification and citations has only those", async () => {
    const m = seqModel(out({ claims: [doorOk] }));
    const verifier = scriptedVerifier(approveAll);
    const o = answerOf(await run(m, { property: "oak-street-cottage", verifier }));
    expect(promptKeys(m, 0).slice(0, 2)).toEqual(["SOP01#3", "SOP03#3.2"]);
    noneOf(promptKeys(m, 0), excludedFor(OAK));
    noneOf([...o.context.values()].map((s) => s.section_key), excludedFor(OAK));
    expect([...o.context.values()].map((s) => s.section_key)).toContain("SOP03#3.2");
    const sent = (verifier.call.mock.calls.map((c) => (c[0] as { user: string }).user)).join("\n");
    expect(sent).not.toContain("Bellview");                                   // the entailment verifier never saw the excluded section
    expect(JSON.stringify(o.llmCalls)).toContain('"property_scope"');
  });
  it("a claim citing an excluded section's handle cannot verify: the handle does not exist in a scoped context", async () => {
    const bellview = claim({ id: "c2", handle: "S3", text: "Bellview guests use the building garage.", quote_fragments: ["Bellview"] });
    const m = seqModel(out({ claims: [doorOk, bellview] }));
    const o = answerOf(await run(m, { property: "oak-street-cottage" }));
    expect(o.answer.claims.map((c) => c.id)).toEqual(["c1"]);
    expect(o.dropped.some((d) => d.id === "c2")).toBe(true);
  });
  it("regeneration cannot bring an excluded section back: both attempts are built from the same eligible context", async () => {
    const m = seqModel(out({ claims: [doorBad] }), out({ claims: [doorOk] }));
    const o = answerOf(await run(m, { property: "oak-street-cottage" }));
    expect(m.generate).toHaveBeenCalledTimes(2);
    expect(promptKeys(m, 1)).toEqual(promptKeys(m, 0));
    noneOf(promptKeys(m, 0), excludedFor(OAK)); noneOf(promptKeys(m, 1), excludedFor(OAK));
    expect(promptKeys(m, 1)).toContain("SOP03#3.2");
    expect(o.answer.claims.map((c) => c.id)).toEqual(["c1"]);
  });
  it("tier 2 (full corpus) for a scoped request excludes other properties too, and its answer resolves against the scoped corpus", async () => {
    const handleOf = (prompt: string, key: string) => new RegExp(`handle='(S\\d+)' key='${key.replace(/[#.]/g, "\\$&")}'`).exec(prompt)?.[1] ?? "S0";
    let n = 0;
    const m: ChatModel & { generate: ReturnType<typeof vi.fn> } = { model: "scripted-chat", generate: vi.fn(async (req: { user: string }) => {
      const o = n++ < 2 ? out({ claims: [doorBad] }) : out({ claims: [{ ...doorOk, handle: handleOf(req.user, "SOP01#3") }] });   // tier 1 verifies nothing twice, tier 2 answers
      return { ...base, text: JSON.stringify(o) };
    }) };
    const o = answerOf(await run(m, { property: "harbor-loft", keys: ["SOP01#3"], tier2Max: 40_000 }));
    expect(m.generate).toHaveBeenCalledTimes(3);
    const tier2Keys = promptKeys(m, 2);
    expect(tier2Keys.length).toBeGreaterThan(50);                                          // the corpus context, not the retrieved one
    noneOf(tier2Keys, excludedFor(HARBOR));
    expect(tier2Keys).toContain("SOP03#3.1");                                              // Harbor Loft's own section is in it
    noneOf([...o.context.values()].map((x) => x.section_key), excludedFor(HARBOR));
    expect(o.answer.claims.map((c) => c.id)).toEqual(["c1"]);
  });
  it("genuine conflicts between applicable SOPs are still disclosed under a property scope", async () => {
    const conflictOut = out({ asks: [ask("a1", "allowed to cancel")], relationships: [{ ask_id: "a1", type: "contradiction", sources: [
      { handle: "S1", quote_fragments: ["the Guest Experience Lead decides whether to cancel the booking"] }, { handle: "S2", quote_fragments: ["only the Operations Manager can cancel"] }] }] });
    const m = seqModel(conflictOut);
    const o = await runPipeline({ question: "Who is allowed to cancel a guest's booking?", property: "harbor-loft" }, { supabase: makeCorpusClient({ directKeys: ["SOP05#3", "SOP07#3", "SOP03#3.3"] }).client,
      embedder: fakeEmbedder(), model: m, verifier: scriptedVerifier(approveAll), tier2: { bandMaxSim: 0.45, maxTokens: 1 } });
    const a = answerOf(o);
    expect(promptKeys(m, 0).slice(0, 2)).toEqual(["SOP05#3", "SOP07#3"]);
    noneOf(promptKeys(m, 0), excludedFor(HARBOR));
    expect(a.answer.relationships.map((r) => r.type)).toEqual(["contradiction"]);
    expect(a.answer.relationships[0].sources.map((s) => s.section_key)).toEqual(["SOP05#3", "SOP07#3"]);
  });
});

describe("claim-level scope (D6) follows the selected property", () => {
  const HEADER = "| Property | Pets allowed? | Limit |";
  const OAK_ROW = "| Oak Street Cottage | **Yes – dogs only** | Max 2 dogs, each under 60 lb |";
  const verify = (selected: string | null, question: string) => verifyStage1({ question, context: ctx("SOP08#2"), nameMasks, propertyScope: scope, selectedProperty: selected ? normalizeText(selected) : null,
    output: out({ asks: [ask("a1", question.slice(0, 30))], claims: [claim({ id: "c1", handle: "S1", text: "Oak Street Cottage allows dogs only.", quote_fragments: [HEADER, OAK_ROW] })] }) });
  it("drops a claim that is only about another property, even when the question names none, and even for an enumerating question", () => {
    const r = verify(HARBOR, "Which properties allow pets");
    expect(r.claims).toHaveLength(0);
    expect(r.dropped.flatMap((d) => d.failed)).toContain("d6:property_scope");
  });
  it("keeps the same claim for the property it is about, and with no selection (the original behaviour)", () => {
    expect(verify(OAK, "Which dogs are allowed here").claims).toHaveLength(1);
    expect(verify(null, "Which properties allow pets").claims).toHaveLength(1);
  });
});

describe("the chat request", () => {
  it("accepts every canonical property and defaults to all properties when the field is missing", () => {
    for (const id of PROPERTY_IDS) expect(ChatRequestSchema.safeParse({ question: "q", property: id }).success).toBe(true);
    const r = ChatRequestSchema.safeParse({ question: "q" });
    expect(r.success && r.data.property).toBeUndefined();
  });
  it("rejects values that are not canonical property ids, safely and without echoing them", async () => {
    for (const bad of ["The Harbor Loft", "harbor loft", "", "ALL", "../../etc", 5, null, ["all"], "riverside-duplex-c"]) expect(ChatRequestSchema.safeParse({ question: "q", property: bad }).success, String(bad)).toBe(false);
    const d = makeDeps();
    const res = await handleChat(post({ question: DOOR_Q, property: "<script>alert(1)</script>" }), d.deps);
    expect(res.status).toBe(400);
    expect(JSON.stringify(await res.json())).not.toContain("script");
    expect(d.admin.rpc).not.toHaveBeenCalled();                                // nothing persisted for an invalid request
  });
  it("a request without the field still works, and a valid property is accepted", async () => {
    expect((await handleChat(post({ question: DOOR_Q }), makeDeps().deps)).status).toBe(200);
    expect((await handleChat(post({ question: DOOR_Q, property: "oak-street-cottage" }), makeDeps().deps)).status).toBe(200);
  });
});
