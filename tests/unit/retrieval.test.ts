import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import type { SupabaseClient } from "@supabase/supabase-js";
import { retrievalConfig, K_FTS, K_OUT, K_VEC } from "@/lib/rag/config";
import { assembleContext, confidenceGate, fetchSections, retrieve, runHybridSearch, type FetchedSection } from "@/lib/rag/retrieve";
import type { HybridRow } from "@/lib/rag/types";
import { parseSopMarkdown } from "@/lib/ingest/parse";
import type { Embedder } from "@/lib/ingest/embed";

// DB-free plumbing tests. Embeddings are fakes; nothing here says anything about semantic quality.
const row = (n: number, over: Partial<HybridRow> = {}): HybridRow => ({
  section_id: `id-${n}`, section_key: `SOP01#${n}`, doc_key: "SOP01", document_id: "doc-1", rrf: 1 / (60 + n),
  vec_rank: n, fts_rank: n, cosine: 0.5, lex_cov: 0.8, ...over,
});
const fetched = (n: number, over: Partial<FetchedSection> = {}): FetchedSection => ({
  id: `id-${n}`, section_key: `SOP01#${n}`, part: 1, numbering: String(n), heading: `Heading ${n}`,
  heading_path: ["SOP 01: Title", `Heading ${n}`], content_md: `text ${n}`, template_ids: [], xrefs: [],
  doc_key: "SOP01", doc_title: "SOP 01: Title", doc_owner: "Owner", last_reviewed: "2026-10-01", doc_version: 1, ...over,
});

describe("retrieval config", () => {
  it("defaults to the SPEC estimates and has no RRF_K", () => {
    expect(retrievalConfig({})).toEqual({ minSim: 0.25, abstainMaxLexCov: 0.5 });
    expect([K_VEC, K_FTS, K_OUT]).toEqual([20, 20, 12]);
  });
  it("reads overrides, treats empty as default and rejects garbage", () => {
    expect(retrievalConfig({ RETRIEVAL_MIN_SIM: "0.3", RETRIEVAL_ABSTAIN_MAX_LEXCOV: "0.4" })).toEqual({ minSim: 0.3, abstainMaxLexCov: 0.4 });
    expect(retrievalConfig({ RETRIEVAL_MIN_SIM: "" }).minSim).toBe(0.25);
    expect(() => retrievalConfig({ RETRIEVAL_MIN_SIM: "abc" })).toThrow(/RETRIEVAL_MIN_SIM/);
    expect(() => retrievalConfig({ RETRIEVAL_ABSTAIN_MAX_LEXCOV: "1.5" })).toThrow(/RETRIEVAL_ABSTAIN_MAX_LEXCOV/);
  });
});

describe("confidence gate (A6 step 4)", () => {
  const cfg = { minSim: 0.25, abstainMaxLexCov: 0.5 };
  const g = (rows: HybridRow[]) => confidenceGate(rows, cfg);
  it("is low only when cosine is low AND lexical coverage is low", () => {
    expect(g([row(1, { cosine: 0.1, lex_cov: 0.3 })]).lowConfidence).toBe(true);
    expect(g([row(1, { cosine: 0.1, lex_cov: 0.6 })]).lowConfidence).toBe(false); // lexical coverage keeps it open
    expect(g([row(1, { cosine: 0.4, lex_cov: 0.3 })]).lowConfidence).toBe(false); // strong cosine keeps it open
  });
  it("uses strict < for cosine and <= for lex_cov at the boundaries", () => {
    expect(g([row(1, { cosine: 0.25, lex_cov: 0.1 })]).lowConfidence).toBe(false);
    expect(g([row(1, { cosine: 0.2499, lex_cov: 0.5 })]).lowConfidence).toBe(true);
    expect(g([row(1, { cosine: 0.2499, lex_cov: 0.5001 })]).lowConfidence).toBe(false);
  });
  it("takes the maximum across results, not the first row", () => {
    const r = g([row(1, { cosine: 0.1, lex_cov: 0.2 }), row(2, { cosine: 0.3, lex_cov: 0.1 })]);
    expect(r.topCosine).toBe(0.3);
    expect(r.lowConfidence).toBe(false);
    expect(g([row(1, { cosine: 0.1, lex_cov: 0.2 }), row(2, { cosine: 0.1, lex_cov: 0.7 })]).maxLexCov).toBe(0.7);
  });
  it("treats no results as low confidence (fallback: abstain)", () => {
    const r = g([]);
    expect(r).toMatchObject({ lowConfidence: true, topCosine: null, maxLexCov: 0 });
  });
  it("handles keyword-only results whose cosine is null", () => {
    expect(g([row(1, { cosine: null, lex_cov: 0.3 })]).lowConfidence).toBe(true);
    expect(g([row(1, { cosine: null, lex_cov: 0.9 })]).lowConfidence).toBe(false);
  });
  it("honours custom thresholds", () => {
    expect(confidenceGate([row(1, { cosine: 0.3, lex_cov: 0.3 })], { minSim: 0.35, abstainMaxLexCov: 0.5 }).lowConfidence).toBe(true);
  });
});

describe("runHybridSearch wiring", () => {
  const client = (result: { data: unknown; error: unknown }) => {
    const rpc = vi.fn().mockResolvedValue(result);
    return { rpc, c: { rpc } as unknown as SupabaseClient };
  };
  it("calls hybrid_search with SPEC defaults and the embedding as a JSON array", async () => {
    const { rpc, c } = client({ data: [row(1)], error: null });
    const emb = [0.1, 0.2, 0.3];
    await runHybridSearch(c, { queryText: "late check-out fee", embedding: emb });
    expect(rpc).toHaveBeenCalledWith("hybrid_search", {
      query_text: "late check-out fee", query_embedding: emb, k_vec: 20, k_fts: 20, k_out: 12, doc_keys: null,
    });
    expect(Array.isArray(rpc.mock.calls[0][1].query_embedding)).toBe(true);
  });
  it("forwards overrides and doc_keys", async () => {
    const { rpc, c } = client({ data: [], error: null });
    await runHybridSearch(c, { queryText: "q", embedding: [1], kVec: 1, kFts: 1000, kOut: 1000, docKeys: ["SOP05"] });
    expect(rpc.mock.calls[0][1]).toMatchObject({ k_vec: 1, k_fts: 1000, k_out: 1000, doc_keys: ["SOP05"] });
  });
  it("throws on an RPC error and returns [] for null data", async () => {
    await expect(runHybridSearch(client({ data: null, error: { message: "permission denied" } }).c,
      { queryText: "q", embedding: [1] })).rejects.toThrow(/hybrid_search failed: permission denied/);
    expect(await runHybridSearch(client({ data: null, error: null }).c, { queryText: "q", embedding: [1] })).toEqual([]);
  });
  it("normalizes missing nullable fields", async () => {
    const { c } = client({ data: [{ ...row(1), vec_rank: undefined, fts_rank: undefined, cosine: undefined }], error: null });
    const [r] = await runHybridSearch(c, { queryText: "q", embedding: [1] });
    expect([r.vec_rank, r.fts_rank, r.cosine]).toEqual([null, null, null]);
  });
});

describe("context assembly (A6 step 6)", () => {
  it("assigns opaque handles S1..Sn in search order and keeps a server-side map", () => {
    const rows = [row(3), row(1), row(2)];
    const map = new Map([1, 2, 3].map((n) => [`id-${n}`, fetched(n)]));
    const { sections, handleMap } = assembleContext(rows, map);
    expect(sections.map((s) => [s.handle, s.section_key])).toEqual([["S1", "SOP01#3"], ["S2", "SOP01#1"], ["S3", "SOP01#2"]]);
    expect(handleMap.get("S2")?.section_key).toBe("SOP01#1");
    expect(handleMap.has("S4")).toBe(false);
    expect(sections.every((s) => !s.via_xref)).toBe(true);
  });
  it("caps direct context at 12", () => {
    const rows = Array.from({ length: 15 }, (_, i) => row(i + 1));
    const map = new Map(rows.map((r, i) => [r.section_id, fetched(i + 1)]));
    const { sections } = assembleContext(rows, map);
    expect(sections).toHaveLength(12);
    expect(sections[11].handle).toBe("S12");
  });
  it("skips sections that vanished between search and fetch and keeps handles contiguous", () => {
    const rows = [row(1), row(2), row(3)];
    const { sections } = assembleContext(rows, new Map([["id-1", fetched(1)], ["id-3", fetched(3)]]));
    expect(sections.map((s) => [s.handle, s.section_key])).toEqual([["S1", "SOP01#1"], ["S2", "SOP01#3"]]);
  });
  it("does not duplicate a section id returned twice", () => {
    const { sections } = assembleContext([row(1), row(1)], new Map([["id-1", fetched(1)]]));
    expect(sections).toHaveLength(1);
  });
  it("keeps distinct parts of one section key as separate handles", () => {
    const rows = [row(1, { section_id: "p1" }), row(1, { section_id: "p2" })];
    const map = new Map([["p1", fetched(1, { id: "p1", part: 1 })], ["p2", fetched(1, { id: "p2", part: 2 })]]);
    const { sections } = assembleContext(rows, map);
    expect(sections.map((s) => [s.handle, s.section_key, s.part])).toEqual([["S1", "SOP01#1", 1], ["S2", "SOP01#1", 2]]);
  });
  it("preserves table text, section identity, template ids and cross-references from the real parser", () => {
    const md = readFileSync(path.resolve(__dirname, "../../sops/05-damage-deposits-and-refunds.md"), "utf8");
    const doc = parseSopMarkdown(md, "05-damage-deposits-and-refunds.md");
    const withTable = doc.sections.find((s) => s.content_md.includes("|") && s.xrefs.length === 0) ?? doc.sections[1];
    const withXref = doc.sections.find((s) => s.xrefs.length > 0)!;
    expect(withXref).toBeTruthy();
    const mk = (s: typeof doc.sections[number], i: number): FetchedSection => ({
      id: `p${i}`, section_key: s.section_key, part: s.part, numbering: s.numbering, heading: s.heading,
      heading_path: s.heading_path, content_md: s.content_md, template_ids: s.template_ids, xrefs: s.xrefs,
      doc_key: doc.doc_key, doc_title: doc.title, doc_owner: doc.owner, last_reviewed: doc.last_reviewed, doc_version: 1,
    });
    const list = [withTable, withXref];
    const map = new Map(list.map((s, i) => [`p${i}`, mk(s, i)]));
    const { sections } = assembleContext(list.map((s, i) => row(i, { section_id: `p${i}`, section_key: s.section_key })), map);
    expect(sections[0].content_md).toBe(withTable.content_md);         // byte-for-byte, tables intact
    expect(sections[1].xrefs).toEqual(withXref.xrefs);                  // xrefs carried for M2 expansion
    expect(sections[1].section_key).toBe(withXref.section_key);
    expect(sections[1].heading_path).toEqual(withXref.heading_path);
  });
});

describe("fetchSections", () => {
  const chain = (result: { data: unknown; error: unknown }) => {
    const inFn = vi.fn().mockResolvedValue(result);
    const select = vi.fn().mockReturnValue({ in: inFn });
    const from = vi.fn().mockReturnValue({ select });
    return { from, select, inFn, c: { from } as unknown as SupabaseClient };
  };
  it("does not query for an empty id list", async () => {
    const m = chain({ data: [], error: null });
    expect((await fetchSections(m.c, [])).size).toBe(0);
    expect(m.from).not.toHaveBeenCalled();
  });
  it("flattens the joined document and defaults null arrays", async () => {
    const m = chain({ data: [{ id: "a", section_key: "SOP02#4.1", part: 1, numbering: "4.1", heading: "h",
      heading_path: null, content_md: "x", template_ids: null, xrefs: null,
      sop_documents: { doc_key: "SOP02", title: "SOP 02: T", owner: "Lead", last_reviewed: "2026-10-20", version: 3 } }], error: null });
    const out = await fetchSections(m.c, ["a"]);
    expect(m.from).toHaveBeenCalledWith("sop_sections");
    expect(m.inFn).toHaveBeenCalledWith("id", ["a"]);
    expect(out.get("a")).toMatchObject({ doc_key: "SOP02", doc_owner: "Lead", doc_version: 3, heading_path: [], template_ids: [], xrefs: [] });
  });
  it("throws on a read error", async () => {
    await expect(fetchSections(chain({ data: null, error: { message: "boom" } }).c, ["a"])).rejects.toThrow(/reading sop_sections failed: boom/);
  });
});

describe("retrieve()", () => {
  const embedder = (vec: number[] | null = [0.5, 0.5]): Embedder & { embed: ReturnType<typeof vi.fn> } => {
    const embed = vi.fn().mockResolvedValue(vec ? [vec] : []);
    return { model: "fake", embed };
  };
  const supa = (rows: HybridRow[], sections: FetchedSection[]) => {
    const rpc = vi.fn().mockResolvedValue({ data: rows, error: null });
    const inFn = vi.fn().mockResolvedValue({ data: sections.map((s) => ({ ...s, sop_documents: { doc_key: s.doc_key,
      title: s.doc_title, owner: s.doc_owner, last_reviewed: s.last_reviewed, version: s.doc_version } })), error: null });
    const from = vi.fn().mockReturnValue({ select: vi.fn().mockReturnValue({ in: inFn }) });
    return { rpc, from, c: { rpc, from } as unknown as SupabaseClient };
  };
  it("abstains without fetching text when confidence is low", async () => {
    const s = supa([row(1, { cosine: 0.05, lex_cov: 0.2 })], [fetched(1)]);
    const r = await retrieve({ supabase: s.c, embedder: embedder(), query: "what is the capital of france" });
    expect(r.lowConfidence).toBe(true);
    expect(r.sections).toEqual([]);
    expect(r.handleMap.size).toBe(0);
    expect(r.rows).toHaveLength(1);            // kept for llm_calls retrieval metadata
    expect(s.from).not.toHaveBeenCalled();     // no section text is read, so no model is called downstream
  });
  it("returns handles and text when confident, embedding the trimmed query once", async () => {
    const e = embedder();
    const s = supa([row(1), row(2)], [fetched(1), fetched(2)]);
    const r = await retrieve({ supabase: s.c, embedder: e, query: "  early check-in cost?  " });
    expect(e.embed).toHaveBeenCalledTimes(1);
    expect(e.embed).toHaveBeenCalledWith(["early check-in cost?"]);
    expect(r.query).toBe("early check-in cost?");
    expect(r.lowConfidence).toBe(false);
    expect(r.sections.map((x) => x.handle)).toEqual(["S1", "S2"]);
  });
  it("forwards doc_keys and uses configured thresholds", async () => {
    const s = supa([row(1, { cosine: 0.3, lex_cov: 0.1 })], [fetched(1)]);
    const r = await retrieve({ supabase: s.c, embedder: embedder(), query: "q", docKeys: ["SOP05"],
      config: { minSim: 0.35, abstainMaxLexCov: 0.5 } });
    expect(s.rpc.mock.calls[0][1].doc_keys).toEqual(["SOP05"]);
    expect(r.lowConfidence).toBe(true);
  });
  it("abstains when the search returns nothing", async () => {
    const r = await retrieve({ supabase: supa([], []).c, embedder: embedder(), query: "q" });
    expect(r.lowConfidence).toBe(true);
  });
  it("drops sections that disappeared between search and fetch", async () => {
    const s = supa([row(1), row(2)], [fetched(2)]);
    const r = await retrieve({ supabase: s.c, embedder: embedder(), query: "q" });
    expect(r.sections.map((x) => [x.handle, x.section_key])).toEqual([["S1", "SOP01#2"]]);
  });
  it("rejects an empty query and an embedder that returns no vector", async () => {
    await expect(retrieve({ supabase: supa([], []).c, embedder: embedder(), query: "   " })).rejects.toThrow(/empty query/);
    await expect(retrieve({ supabase: supa([], []).c, embedder: embedder(null), query: "q" })).rejects.toThrow(/no vector/);
  });
  it("propagates embedder failures instead of swallowing them", async () => {
    const e: Embedder = { model: "x", embed: async () => { throw new Error("embedding request failed (status 0)"); } };
    await expect(retrieve({ supabase: supa([], []).c, embedder: e, query: "q" })).rejects.toThrow(/embedding request failed/);
  });
});
