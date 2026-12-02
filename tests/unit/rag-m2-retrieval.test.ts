import { beforeEach, describe, expect, it } from "vitest";
import { expandCrossReferences, fetchCorpusContext, retrieve } from "@/lib/rag/retrieve";
import { clearNameMaskCache } from "@/lib/rag/masks";
import type { ContextSection } from "@/lib/rag/types";
import { fakeEmbedder } from "./chat-fixtures";
import { makeCorpusClient } from "./corpus-client";
import { allSections } from "./rag-fixtures";

// A6 step 5 (cross-reference expansion) and the tier 2 corpus context (step 7), over the real corpus and its real xrefs.
beforeEach(() => clearNameMaskCache());
const EMB = [0.1, 0.2, 0.3];
const ctxOf = async (keys: string[]): Promise<ContextSection[]> => {
  const c = makeCorpusClient({ directKeys: keys });
  return (await retrieve({ supabase: c.client, embedder: fakeEmbedder(), query: "q", expand: false })).sections;
};
const docSearches = (c: ReturnType<typeof makeCorpusClient>) => c.rpc.mock.calls.filter(([, a]) => (a as { doc_keys?: string[] | null }).doc_keys);

describe("cross-reference expansion (A6 step 5)", () => {
  it("adds the section-level target and its children, and the best section of a document-level target, after the direct hits", async () => {
    const c = makeCorpusClient({ directKeys: ["SOP01#3"] });                    // xrefs: SOP03 (document), SOP01#4 (section)
    const sections = await ctxOf(["SOP01#3"]);
    const added = await expandCrossReferences({ supabase: c.client, direct: sections, embedding: EMB, queryText: "q" });
    const keys = added.map((s) => s.section_key);
    const children = allSections.filter(({ s }) => s.parent_key === "SOP01#4").map(({ s }) => s.section_key);
    // targets are expanded in the order the section lists its references: SOP03 (document-level) first, then SOP01#4 and its children
    expect(keys[0].startsWith("SOP03#")).toBe(true);
    expect(keys[1]).toBe("SOP01#4");                                           // the referenced section itself, then its children
    for (const k of children) expect(keys).toContain(k);
    expect(keys.some((k) => k.startsWith("SOP03#"))).toBe(true);               // the best SOP03 section
    expect(keys.filter((k) => k.startsWith("SOP03#"))).toHaveLength(1);        // one section per referenced document
    expect(added.every((s) => s.via_xref)).toBe(true);
    expect(added.map((s) => s.handle)).toEqual(added.map((_, i) => `S${i + 2}`));   // handles continue after the 1 direct section
  });
  it("resolves all document-level references with ONE hybrid_search call carrying every referenced document", async () => {
    const c = makeCorpusClient({ directKeys: ["SOP01#3", "SOP05#3"] });         // SOP01#3: SOP03; SOP05#3: SOP01
    const sections = await ctxOf(["SOP01#3", "SOP05#3"]);
    c.rpc.mockClear();
    await expandCrossReferences({ supabase: c.client, direct: sections, embedding: EMB, queryText: "the standalone query" });
    expect(docSearches(c)).toHaveLength(1);
    expect(docSearches(c)[0][1]).toMatchObject({ query_text: "the standalone query", query_embedding: EMB });
    expect([...(docSearches(c)[0][1] as { doc_keys: string[] }).doc_keys].sort()).toEqual(["SOP01", "SOP03"]);
  });
  it("adds at most 6 sections", async () => {
    const c = makeCorpusClient();
    const sections = await ctxOf(["SOP08#5", "SOP05#2", "SOP05#5.1", "SOP01#6", "SOP06#2"]);   // many references between them
    const added = await expandCrossReferences({ supabase: c.client, direct: sections, embedding: EMB, queryText: "q" });
    expect(added.length).toBeLessThanOrEqual(6);
    expect(added.length).toBeGreaterThan(3);
  });
  it("never adds a section that is already in the context, and never twice", async () => {
    const c = makeCorpusClient();
    const sections = await ctxOf(["SOP01#3", "SOP01#4", "SOP03#2"]);            // SOP01#3 references SOP01#4 and SOP03; both are already direct hits
    const added = await expandCrossReferences({ supabase: c.client, direct: sections, embedding: EMB, queryText: "q" });
    const ids = [...sections, ...added].map((s) => s.section_id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(added.map((s) => s.section_key)).not.toContain("SOP01#4");
  });
  it("expands the xrefs of the top 5 results only", async () => {
    const c = makeCorpusClient();
    const sections = await ctxOf(["SOP10#1", "SOP10#2", "SOP10#3", "SOP10#4", "SOP09#1", "SOP01#3"]);   // SOP01#3 is the 6th: its xrefs must be ignored
    const added = await expandCrossReferences({ supabase: c.client, direct: sections, embedding: EMB, queryText: "q" });
    expect(added.map((s) => s.section_key)).not.toContain("SOP01#4");
    expect(added.some((s) => s.section_key.startsWith("SOP03#"))).toBe(false);
  });
  it("is depth 1: the references of an added section are not followed", async () => {
    const c = makeCorpusClient();
    const sections = await ctxOf(["SOP05#3"]);                                  // -> SOP01 (document); SOP01's own sections reference other documents
    c.rpc.mockClear();
    const added = await expandCrossReferences({ supabase: c.client, direct: sections, embedding: EMB, queryText: "q" });
    expect(added.length).toBeGreaterThan(0);
    expect(docSearches(c)).toHaveLength(1);                                     // no second round of document-level searches
    expect(added.map((s) => s.section_key.split("#")[0])).toEqual(["SOP01"]);
  });
  it("makes no database call at all when the top results carry no references", async () => {
    const c = makeCorpusClient();
    const sections = (await ctxOf(["SOP10#1"])).map((s) => ({ ...s, xrefs: [] }));
    c.rpc.mockClear(); c.from.mockClear();
    expect(await expandCrossReferences({ supabase: c.client, direct: sections, embedding: EMB, queryText: "q" })).toEqual([]);
    expect(c.rpc).not.toHaveBeenCalled();
    expect(c.from).not.toHaveBeenCalled();
  });
  it("the added sections are fetched through the caller's client (RLS) and carry full text and metadata", async () => {
    const c = makeCorpusClient();
    const added = await expandCrossReferences({ supabase: c.client, direct: await ctxOf(["SOP01#3"]), embedding: EMB, queryText: "q" });
    const s = added.find((x) => x.section_key === "SOP01#4")!;
    expect(s).toMatchObject({ doc_key: "SOP01", via_xref: true });
    expect(s.content_md.length).toBeGreaterThan(20);
    expect(s.doc_owner).toBeTruthy();
  });
});

describe("retrieve() with expansion", () => {
  it("expansion is OFF by default (retrieval-eval measures direct retrieval only) and ON when asked", async () => {
    const c = makeCorpusClient({ directKeys: ["SOP01#3"] });
    const off = await retrieve({ supabase: c.client, embedder: fakeEmbedder(), query: "q" });
    expect(off.expanded).toEqual([]);
    expect(off.sections.map((s) => s.section_key)).toEqual(["SOP01#3"]);
    const on = await retrieve({ supabase: c.client, embedder: fakeEmbedder(), query: "q", expand: true });
    expect(on.sections[0].section_key).toBe("SOP01#3");                          // direct hits first
    expect(on.sections.slice(1).every((s) => s.via_xref)).toBe(true);
    expect(on.expanded).toHaveLength(on.sections.length - 1);
    expect([...on.handleMap.keys()]).toEqual(on.sections.map((s) => s.handle));
    expect(on.embedding).toEqual([0.1, 0.2, 0.3]);                               // no second embedding call is needed
  });
  it("a failing expansion degrades to the direct hits and is flagged, instead of failing or abstaining", async () => {
    const c = makeCorpusClient({ directKeys: ["SOP01#3"], failDocKeySearch: true });
    const r = await retrieve({ supabase: c.client, embedder: fakeEmbedder(), query: "q", expand: true });
    expect(r.expansionFailed).toBe(true);
    expect(r.sections.map((s) => s.section_key)).toEqual(["SOP01#3"]);
    expect(r.lowConfidence).toBe(false);
  });
  it("never expands a low-confidence result", async () => {
    const c = makeCorpusClient({ directKeys: ["SOP01#3"], cosine: 0.05, lexCov: 0.1 });
    const r = await retrieve({ supabase: c.client, embedder: fakeEmbedder(), query: "q", expand: true });
    expect(r).toMatchObject({ lowConfidence: true, sections: [], expanded: [] });
    expect(c.rpc).toHaveBeenCalledTimes(1);
  });
});

describe("tier 2 corpus context (A6 step 7)", () => {
  it("is the full active corpus ordered by document and section, with handles S1..Sn, without the #0 preambles", async () => {
    const c = makeCorpusClient({ reverse: true });                                   // the database promises no row order: the code must sort
    const t = await fetchCorpusContext(c.client);
    const expected = allSections.map(({ s }) => s).filter((s) => !s.section_key.endsWith("#0"));
    expect(t.sections).toHaveLength(expected.length);
    expect(t.sections.map((s) => s.handle)).toEqual(expected.map((_, i) => `S${i + 1}`));
    expect(t.sections.map((s) => s.section_key)).toEqual([...expected].sort((x, y) => x.section_key.split("#")[0].localeCompare(y.section_key.split("#")[0]) || x.ordinal - y.ordinal).map((s) => s.section_key));
    const docs = t.sections.map((s) => s.doc_key);
    expect(docs).toEqual([...docs].sort());                                       // documents in order
    const sop05 = t.sections.filter((s) => s.doc_key === "SOP05").map((s) => s.section_key);
    expect(sop05.slice(0, 3)).toEqual(["SOP05#1", "SOP05#2", "SOP05#3"]);          // sections in document order
    expect(t.sections.every((s) => !s.via_xref && s.content_md.length > 0)).toBe(true);
    expect(t.tokens).toBe(expected.reduce((n, s) => n + s.token_count, 0));
    expect([...t.handleMap.keys()]).toEqual(t.sections.map((s) => s.handle));
  });
});
