import { beforeAll, describe, expect, it } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import type { SupabaseClient } from "@supabase/supabase-js";
import { clients } from "../rls/helpers";
import { parseSopMarkdown, type ParsedDocument } from "@/lib/ingest/parse";
import { applyIngestion } from "@/lib/ingest/apply";
import { fakeEmbedder } from "@/lib/ingest/embed";
import { retrieve, runHybridSearch } from "@/lib/rag/retrieve";
import { keywordOrKeys } from "@/lib/rag/retrieval-metrics";

// Plumbing and lexical-arm tests against the real SOP corpus on the LOCAL stack only (TEST_JWT_SECRET set).
// Embeddings are deterministic fakes: nothing here measures semantic retrieval quality. These tests ingest the
// SOPs with fake embeddings, so they refuse to run against a remote project (hp-dev holds real embeddings).
const LOCAL = Boolean(process.env.TEST_JWT_SECRET);
const ROOT = path.resolve(__dirname, "../..");
const emb = fakeEmbedder();

describe.skipIf(!LOCAL)("retrieval against the local stack (fake embeddings, plumbing only)", () => {
  let a: SupabaseClient, anon: SupabaseClient;
  const docs = new Map<string, ParsedDocument>();

  beforeAll(async () => {
    const c = await clients();
    ({ a, anon } = c);
    const dir = path.join(ROOT, "sops");
    const parsed = readdirSync(dir).filter((f) => f.endsWith(".md")).sort()
      .map((f) => parseSopMarkdown(readFileSync(path.join(dir, f), "utf8"), f));
    parsed.forEach((d) => docs.set(d.doc_key, d));
    const r = await applyIngestion(c.admin, parsed, { env: "development", embedder: emb, source: "folder" });
    expect(r.errors).toEqual([]);
  });

  const search = async (q: string, extra: Partial<Parameters<typeof runHybridSearch>[1]> = {}) =>
    runHybridSearch(a, { queryText: q, embedding: (await emb.embed([q]))[0], ...extra });

  it("returns at most 12 rows, never a '#0' section, and fixes RRF at k = 60", async () => {
    const rows = await search("What is the earliest time a door code can be sent to a guest?");
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.length).toBeLessThanOrEqual(12);
    expect(rows.every((r) => !r.section_key.endsWith("#0"))).toBe(true);
    for (const r of rows) {
      const expected = (r.vec_rank ? 1 / (60 + r.vec_rank) : 0) + (r.fts_rank ? 1 / (60 + r.fts_rank) : 0);
      expect(r.rrf).toBeCloseTo(expected, 12);
      expect(r.lex_cov).toBeGreaterThanOrEqual(0);
      expect(r.lex_cov).toBeLessThanOrEqual(1);
    }
    expect([...rows].sort((x, y) => y.rrf - x.rrf).map((r) => r.section_id)).toEqual(rows.map((r) => r.section_id));
  });

  it("keyword arm uses OR semantics: a natural-language question still reaches its expected section (lexical)", async () => {
    // G01 and G03 expect SOP01#3 and SOP03#3.3; the AND form would return almost nothing for these questions.
    for (const [q, key] of [["What is the earliest time a door code can be sent to a guest?", "SOP01#3"],
                            ["How many cars can a guest bring to Bellview Tower 1207?", "SOP03#3.3"]] as const) {
      const rows = await search(q, { kVec: 1, kFts: 20, kOut: 1000 });
      expect(keywordOrKeys(rows)).toContain(key);
    }
  });

  it("restricts to doc_keys when given", async () => {
    const rows = await search("deposit refund", { docKeys: ["SOP05"] });
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((r) => r.doc_key === "SOP05")).toBe(true);
  });

  it("falls back to the vector arm when the query has no usable lexemes", async () => {
    const rows = await search("the of and to");
    expect(rows.length).toBeGreaterThan(0);                       // vector arm still answers
    expect(rows.every((r) => r.fts_rank === null)).toBe(true);    // keyword arm contributes nothing
    expect(rows.every((r) => r.lex_cov === 0)).toBe(true);
  });

  it("fires the confidence gate on a query with no lexical overlap and a near-zero fake cosine", async () => {
    const r = await retrieve({ supabase: a, embedder: emb, query: "zzqx plorf wibble quux" });
    expect(r.gate.maxLexCov).toBe(0);
    expect(r.gate.topCosine).toBeLessThan(0.25);                  // fake vectors are near-orthogonal
    expect(r.lowConfidence).toBe(true);
    expect(r.sections).toEqual([]);
  });

  it("keeps the gate open when lexical coverage is high even though fake cosine is near zero", async () => {
    const r = await retrieve({ supabase: a, embedder: emb, query: "What is the earliest time a door code can be sent to a guest?" });
    expect(r.gate.topCosine!).toBeLessThan(0.25);
    expect(r.gate.maxLexCov).toBeGreaterThan(0.5);
    expect(r.lowConfidence).toBe(false);
  });

  it("assembles handles with exact stored text, tables intact and xrefs preserved", async () => {
    const r = await retrieve({ supabase: a, embedder: emb, query: "What does standard early check-in cost and when is it available?" });
    expect(r.sections.length).toBeGreaterThan(0);
    expect(r.sections.map((s) => s.handle)).toEqual(r.sections.map((_, i) => `S${i + 1}`));
    for (const s of r.sections) {
      const parsed = docs.get(s.doc_key)!.sections.find((p) => p.section_key === s.section_key && p.part === s.part)!;
      expect(s.content_md).toBe(parsed.content_md);               // exact text, tables and templates intact
      expect(s.xrefs).toEqual(parsed.xrefs);
      expect(s.template_ids).toEqual(parsed.template_ids);
      expect(s.heading_path).toEqual(parsed.heading_path);
      expect(s.doc_owner).toBe(docs.get(s.doc_key)!.owner);
    }
    expect(r.sections.some((s) => s.section_key === "SOP02#4.1")).toBe(true);
  });

  it("is denied to anonymous callers (1.1-C3)", async () => {
    const { error } = await anon.rpc("hybrid_search", { query_text: "x", query_embedding: (await emb.embed(["x"]))[0] });
    expect(error).toBeTruthy();
  });
});
