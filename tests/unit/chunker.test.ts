import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { parseSopMarkdown, extractXrefs } from "@/lib/ingest/parse";

// A5 / A12 chunker snapshot tests on the real corpus. The expected key list was produced by an
// independent implementation during spec validation (99 chunks).
const EXPECTED_KEYS: Record<string, string[]> = {
  "SOP01": [
    "SOP01#0",
    "SOP01#1",
    "SOP01#2",
    "SOP01#3",
    "SOP01#4",
    "SOP01#4/bellview-tower-1207-extra-step",
    "SOP01#4/oak-street-cottage-backup",
    "SOP01#5",
    "SOP01#6",
    "SOP01#7",
    "SOP01#8",
    "SOP01#9"
  ],
  "SOP02": [
    "SOP02#0",
    "SOP02#1",
    "SOP02#2",
    "SOP02#3",
    "SOP02#4.1",
    "SOP02#4.2",
    "SOP02#4.3",
    "SOP02#5.1",
    "SOP02#5.2",
    "SOP02#5.3",
    "SOP02#6",
    "SOP02#7"
  ],
  "SOP03": [
    "SOP03#0",
    "SOP03#1",
    "SOP03#2",
    "SOP03#3.1",
    "SOP03#3.2",
    "SOP03#3.3",
    "SOP03#3.4",
    "SOP03#4",
    "SOP03#5"
  ],
  "SOP04": [
    "SOP04#0",
    "SOP04#1",
    "SOP04#2",
    "SOP04#3",
    "SOP04#4",
    "SOP04#5",
    "SOP04#6",
    "SOP04#7"
  ],
  "SOP05": [
    "SOP05#0",
    "SOP05#1",
    "SOP05#2",
    "SOP05#3",
    "SOP05#4",
    "SOP05#5.1",
    "SOP05#5.2",
    "SOP05#6",
    "SOP05#7",
    "SOP05#8",
    "SOP05#9"
  ],
  "SOP06": [
    "SOP06#0",
    "SOP06#1",
    "SOP06#2",
    "SOP06#3",
    "SOP06#4",
    "SOP06#5",
    "SOP06#6",
    "SOP06#7",
    "SOP06#8"
  ],
  "SOP07": [
    "SOP07#0",
    "SOP07#1",
    "SOP07#2",
    "SOP07#3",
    "SOP07#4",
    "SOP07#5",
    "SOP07#6",
    "SOP07#7",
    "SOP07#8"
  ],
  "SOP08": [
    "SOP08#0",
    "SOP08#1",
    "SOP08#2",
    "SOP08#3",
    "SOP08#4",
    "SOP08#5",
    "SOP08#6",
    "SOP08#7",
    "SOP08#8"
  ],
  "SOP09": [
    "SOP09#0",
    "SOP09#1",
    "SOP09#2",
    "SOP09#3",
    "SOP09#4",
    "SOP09#5",
    "SOP09#6",
    "SOP09#7",
    "SOP09#8",
    "SOP09#9"
  ],
  "SOP10": [
    "SOP10#0",
    "SOP10#1",
    "SOP10#2",
    "SOP10#3",
    "SOP10#4",
    "SOP10#5",
    "SOP10#6",
    "SOP10#7",
    "SOP10#8",
    "SOP10#9"
  ]
};

const SOP_DIR = path.resolve(__dirname, "../../sops");
const files = readdirSync(SOP_DIR).filter((f) => f.endsWith(".md")).sort();
const docs = files.map((f) => parseSopMarkdown(readFileSync(path.join(SOP_DIR, f), "utf8"), f));
const byKey = Object.fromEntries(docs.map((d) => [d.doc_key, d]));
const section = (key: string) => docs.flatMap((d) => d.sections).find((s) => s.section_key === key)!;

describe("corpus parsing", () => {
  it("parses all 10 SOPs without errors or warnings", () => {
    expect(files).toHaveLength(10);
    for (const d of docs) {
      expect(d.errors, d.doc_key).toEqual([]);
      expect(d.warnings, d.doc_key).toEqual([]);
    }
  });

  it("produces exactly the expected section keys, in order", () => {
    for (const d of docs) expect(d.sections.map((s) => s.section_key), d.doc_key).toEqual(EXPECTED_KEYS[d.doc_key]);
    expect(docs.flatMap((d) => d.sections)).toHaveLength(99);
  });

  it("extracts metadata", () => {
    expect(byKey.SOP05.owner).toBe("Finance & Guest Experience Lead");
    expect(byKey.SOP05.title).toBe("SOP 05: Damage Deposits, Deductions and Refunds");
    expect(byKey.SOP05.number).toBe(5);
    expect(byKey.SOP08.last_reviewed).toBe("2026-09-18");
    expect(byKey.SOP10.last_reviewed).toBe("2026-11-02");
    expect(byKey.SOP03.applies_to).toBe("All VAs and cleaners");
  });

  it("has no empty sections, single-part sections and full heading paths", () => {
    for (const s of docs.flatMap((d) => d.sections)) {
      expect(s.content_md.trim().length, s.section_key).toBeGreaterThan(0);
      expect(s.part).toBe(1);
      expect(s.embed_text.startsWith(s.heading_path.join(" > ") + "\n")).toBe(true);
    }
    expect(section("SOP05#5.1").heading_path).toEqual([
      "SOP 05: Damage Deposits, Deductions and Refunds", "5. Deductions", "5.1 What can be deducted"]);
    expect(section("SOP01#4/bellview-tower-1207-extra-step").parent_key).toBe("SOP01#4");
  });

  it("keeps every table intact inside one section", () => {
    for (const d of docs) {
      const tables = d.raw_markdown.match(/(?:^\|.*\|\n?)+/gm) ?? [];
      for (const t of tables) {
        expect(d.sections.some((s) => s.content_md.includes(t.trim())), `${d.doc_key} table`).toBe(true);
      }
    }
    expect(section("SOP06#4").content_md).toContain("| Property unusable, guest must move | — | Full refund of remaining nights + help finding another place |");
  });

  it("finds exactly the 24 templates listed in A2 and no bold table cells", () => {
    const ids = docs.flatMap((d) => d.sections.flatMap((s) => s.template_ids)).sort();
    expect(ids).toEqual(["A1", "A2", "A3", "C1", "C2", "D1", "D2", "D3", "E0", "E1", "E2", "L1", "L2", "M1",
      "N1", "N2", "P1", "P2", "PT1", "PT2", "R1", "T1", "T2", "W1"].sort());
    expect(ids).toHaveLength(24);
    expect(section("SOP10#2").template_ids).toEqual([]);
    expect(section("SOP03#3.3").template_ids).toEqual(["P2"]);
  });

  it("extracts cross-document and same-document references", () => {
    const has = (key: string, doc: string, sec: string | null) =>
      expect(section(key).xrefs.some((x) => x.doc_key === doc && x.section === sec), `${key} -> ${doc} ${sec}`).toBe(true);
    has("SOP05#2", "SOP05", "7");          // '(section 7)', needed by G09
    has("SOP03#3.3", "SOP01", "4");        // 'SOP 01 section 4'
    has("SOP01#6", "SOP10", "5");          // 'SOP 10 section 5'
    has("SOP02#6", "SOP05", "6");
    has("SOP01#3", "SOP01", "4");          // '(see section 4)'
    has("SOP01#3", "SOP03", null);         // '(see SOP 03 Parking)'
    has("SOP08#5", "SOP08", "6");
    expect(extractXrefs("follow SOP 10 section 5 now", "SOP01")).toEqual([{ doc_key: "SOP10", section: "5", raw: "SOP 10 section 5" }]);
  });

  it("hashes are stable across re-parsing and CRLF input", () => {
    const f = files[0];
    const a = parseSopMarkdown(readFileSync(path.join(SOP_DIR, f), "utf8"), f);
    const b = parseSopMarkdown(readFileSync(path.join(SOP_DIR, f), "utf8").replace(/\n/g, "\r\n"), f);
    expect(b.content_hash).toBe(a.content_hash);
    expect(b.sections.map((s) => s.embed_hash)).toEqual(a.sections.map((s) => s.embed_hash));
  });
});

describe("document validation", () => {
  it("derives keys from H1, then filename, then slug", () => {
    expect(parseSopMarkdown("# SOP 11: Vendors\n\n## 1. A\nx", "x.md").doc_key).toBe("SOP11");
    expect(parseSopMarkdown("# Vendors\n\n## 1. A\nx", "12-vendors.md").doc_key).toBe("SOP12");
    expect(parseSopMarkdown("# Vendors\n\n## 1. A\nx", "vendors list.md").doc_key).toBe("DOC-vendors-list");
  });
  it("reports a missing H1, no '##' sections and duplicate keys", () => {
    expect(parseSopMarkdown("## 1. A\nx", "a.md").errors).toContain("missing H1");
    expect(parseSopMarkdown("# SOP 50: X\n\ntext", "a.md").errors).toContain("no '##' section");
    const dup = parseSopMarkdown("# SOP 50: X\n\n## 1. A\nx\n\n## 1. B\ny", "a.md");
    expect(dup.sections.map((s) => s.section_key)).toEqual(["SOP50#0", "SOP50#1", "SOP50#1-2"]);
    expect(dup.warnings[0]).toMatch(/duplicate section key/);
  });
  it("splits oversized sections at block boundaries and repeats table headers", () => {
    const rows = Array.from({ length: 400 }, (_, i) => `| item ${i} | value ${i} padding padding |`).join("\n");
    const d = parseSopMarkdown(`# SOP 50: Big\n\n## 1. Table\n| Item | Value |\n|---|---|\n${rows}\n`, "a.md");
    const parts = d.sections.filter((s) => s.section_key === "SOP50#1");
    expect(parts.length).toBeGreaterThan(1);
    for (const p of parts) expect(p.content_md.startsWith("| Item | Value |\n|---|---|")).toBe(true);
    expect(parts.map((p) => p.part)).toEqual(parts.map((_, i) => i + 1));
  });
});
