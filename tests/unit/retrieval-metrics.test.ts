import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { parseSopMarkdown } from "@/lib/ingest/parse";
import {
  docKeyOf, docPrecisionAt, isAbstentionPositive, isAnswerable, keywordAndKeys, keywordOrKeys, macro, pooled,
  recallAt, type GoldenCase,
} from "@/lib/rag/retrieval-metrics";
import type { HybridRow } from "@/lib/rag/types";

const ROOT = path.resolve(__dirname, "../..");
const golden = JSON.parse(readFileSync(path.join(ROOT, "eval/golden.json"), "utf8")) as GoldenCase[];
const hr = (key: string, over: Partial<HybridRow>): HybridRow => ({
  section_id: key, section_key: key, doc_key: docKeyOf(key), document_id: "d", rrf: 0, vec_rank: null, fts_rank: null,
  cosine: null, lex_cov: 0, ...over,
});

describe("golden set fidelity (A12, Appendix A)", () => {
  it("is a verbatim copy of the SPEC Appendix A block", () => {
    const spec = readFileSync(path.join(ROOT, "SPEC.md"), "utf8");
    const block = spec.slice(spec.indexOf("## Appendix A.")).match(/```json\n([\s\S]*?)\n```/)![1];
    expect(readFileSync(path.join(ROOT, "eval/golden.json"), "utf8")).toBe(block + "\n");
    expect(golden).toEqual(JSON.parse(block));
  });
  it("has G01 to G30 with exactly the eight holdout cases the SPEC names", () => {
    expect(golden.map((c) => c.id)).toEqual(Array.from({ length: 30 }, (_, i) => `G${String(i + 1).padStart(2, "0")}`));
    expect(golden.filter((c) => c.holdout).map((c) => c.id)).toEqual(["G05", "G10", "G13", "G18", "G21", "G23", "G26", "G28"]);
  });
  it("classifies answerable and abstention-positive cases per A12", () => {
    expect(golden.filter(isAbstentionPositive).map((c) => c.id)).toEqual(["G19", "G20", "G21", "G24", "G25", "G28", "G29"]);
    expect(isAnswerable(golden.find((c) => c.id === "G22")!)).toBe(true);   // ['not_covered','partial']
    expect(isAnswerable(golden.find((c) => c.id === "G20")!)).toBe(false);
  });
  it("every expected and acceptable section key exists in the chunker output", () => {
    const keys = new Set<string>();
    const dir = path.join(ROOT, "sops");
    for (const f of readdirSync(dir).filter((x) => x.endsWith(".md"))) {
      parseSopMarkdown(readFileSync(path.join(dir, f), "utf8"), f).sections.forEach((s) => keys.add(s.section_key));
    }
    const missing = golden.flatMap((c) => [...c.expected_sections, ...c.acceptable_sections]
      .filter((k) => !keys.has(k)).map((k) => `${c.id}:${k}`));
    expect(missing).toEqual([]);
  });
});

describe("retrieval metrics", () => {
  it("computes recall@n over expected keys", () => {
    expect(recallAt(["A#1", "B#2", "C#3"], ["B#2", "D#4"], 12)).toEqual({ found: 1, total: 2 });
    expect(recallAt(["A#1", "B#2", "C#3"], ["C#3"], 2)).toEqual({ found: 0, total: 1 });   // outside the cut-off
    expect(recallAt([], [], 12)).toEqual({ found: 0, total: 0 });
  });
  it("computes doc-precision@n against the expected documents", () => {
    expect(docPrecisionAt(["SOP05#1", "SOP05#2", "SOP02#1", "SOP08#1", "SOP05#4"], ["SOP05#3", "SOP08#2"], 5)).toEqual({ found: 4, total: 5 });
    expect(docPrecisionAt(["SOP05#1"], ["SOP05#3"], 5)).toEqual({ found: 1, total: 1 });  // fewer than n results
  });
  it("derives the OR keyword top-20 from fts_rank, in order, ignoring vector-only rows", () => {
    const rows = [hr("A#1", { fts_rank: 2 }), hr("B#1", { vec_rank: 1 }), hr("C#1", { fts_rank: 1 })];
    expect(keywordOrKeys(rows)).toEqual(["C#1", "A#1"]);
    const many = Array.from({ length: 25 }, (_, i) => hr(`D#${i}`, { fts_rank: i + 1 }));
    expect(keywordOrKeys(many)).toHaveLength(20);
  });
  it("derives the AND keyword set from lex_cov = 1 and flags overflow", () => {
    const rows = [hr("A#1", { fts_rank: 1, lex_cov: 1 }), hr("B#1", { fts_rank: 2, lex_cov: 0.8 }), hr("C#1", { fts_rank: 3, lex_cov: 1 })];
    expect(keywordAndKeys(rows)).toEqual({ keys: ["A#1", "C#1"], overflow: false });
    const many = Array.from({ length: 22 }, (_, i) => hr(`E#${i}`, { fts_rank: i + 1, lex_cov: 1 }));
    expect(keywordAndKeys(many)).toMatchObject({ overflow: true });
    expect(keywordAndKeys(many).keys).toHaveLength(20);
  });
  it("macro averages per case and pools across cases, skipping cases without expectations", () => {
    const rs = [{ found: 1, total: 1 }, { found: 1, total: 3 }, { found: 0, total: 0 }];
    expect(macro(rs)).toBeCloseTo((1 + 1 / 3) / 2);
    expect(pooled(rs)).toBeCloseTo(2 / 4);
    expect(macro([])).toBeNull();
    expect(pooled([{ found: 0, total: 0 }])).toBeNull();
  });
});
