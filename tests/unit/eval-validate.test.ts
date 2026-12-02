import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { parseSopMarkdown, type ParsedDocument } from "@/lib/ingest/parse";
import type { GoldenCase } from "@/lib/rag/retrieval-metrics";
import { HOLDOUT_IDS, fixedStrings, validateGolden } from "@/lib/eval/validate";

// A12 golden-set validation, on the REAL files and with deliberate mutations (a validator that cannot fail proves nothing).
const root = path.resolve(__dirname, "../..");
const read = (p: string) => readFileSync(path.join(root, p), "utf8");
const dir = (d: string): ParsedDocument[] => readdirSync(path.join(root, d)).filter((f) => f.endsWith(".md")).sort().map((f) => parseSopMarkdown(read(`${d}/${f}`), f));
const golden = JSON.parse(read("eval/golden.json")) as GoldenCase[];
const probes = JSON.parse(read("eval/golden-probes.json")) as Record<string, string>;
const corpus = dir("sops"), fixtures = dir("eval/fixtures");
const run = (g: GoldenCase[] = golden, p = probes, c = corpus, f: ParsedDocument[] | null = fixtures) => validateGolden({ golden: g, corpus: c, fixtures: f, probes: p });
const mutate = (id: string, fn: (c: GoldenCase) => void) => { const copy = structuredClone(golden); fn(copy.find((x) => x.id === id)!); return copy; };

describe("the real files", () => {
  it("validates with zero problems (the SPEC records the same result for its own replica)", () => {
    const r = run();
    expect(r.problems).toEqual([]);
    expect(r.notes).toEqual([]);
    expect(r.stats).toMatchObject({ cases: 30, withQuestion: 30, holdout: 8, probesChecked: 20 });
    expect(r.stats.corpusLines).toBeGreaterThan(400);
  });
  it("also validates without eval/fixtures (nothing in the 30 cases needs them to resolve)", () => {
    expect(run(golden, probes, corpus, null).problems).toEqual([]);
  });
  it("the corpus used is exactly the 10 production SOPs; fixtures are separate and reserved", () => {
    expect(corpus).toHaveLength(10);
    expect(fixtures.map((d) => d.doc_key).sort()).toEqual(["SOP98", "SOP99"]);
    expect(corpus.some((d) => /^SOP9\d$/.test(d.doc_key))).toBe(false);
  });
});

describe("integrity against SPEC v1.1 (the files are copies, not inventions)", () => {
  const spec = read("SPEC.md");
  it("eval/golden.json equals the Appendix A JSON block", () => {
    const block = /```json\n(\[[\s\S]*?\n\])\n```/.exec(spec)![1];
    expect(JSON.parse(block)).toEqual(golden);
  });
  it("eval/golden-probes.json equals the Appendix A probe table", () => {
    const part = spec.split("Positive probes for validate-golden")[1].split("Notes on corrections")[0];
    const table: Record<string, string> = {};
    for (const m of part.matchAll(/^\|\s*(G\d+)\s*\|\s*(.+?)\s*\|\s*$/gm)) if (m[1] !== "Case") table[m[1]] = m[2].replace(/\\_/g, "_");
    expect(probes).toEqual(table);
    expect(Object.keys(table)).toHaveLength(20);
  });
  it("the fixtures equal the Appendix B code blocks", () => {
    for (const name of ["99-eval-injection-fixture.md", "98-eval-umbrella-fixture.md"]) {
      const block = new RegExp(`eval/fixtures/${name.replace(/\./g, "\\.")}[^\\n]*\\n\\n\`\`\`markdown\\n([\\s\\S]*?)\\n\`\`\``).exec(spec)![1];
      expect(read(`eval/fixtures/${name}`)).toBe(block + "\n");
    }
  });
  it("the holdout ids are the eight named in Appendix A", () => {
    expect(golden.filter((g) => g.holdout).map((g) => g.id).sort()).toEqual([...HOLDOUT_IDS].sort());
  });
});

describe("mutations are caught", () => {
  const problems = (g: GoldenCase[], p = probes) => run(g, p).problems.join("\n");
  it("a section key that does not exist", () => expect(problems(mutate("G01", (c) => { c.expected_sections = ["SOP01#99"]; }))).toMatch(/G01: referenced section SOP01#99 does not exist/));
  it("an unknown key in acceptable_sections or in the relationship expectation", () => {
    expect(problems(mutate("G07", (c) => { c.acceptable_sections.push("SOP10#99"); }))).toMatch(/SOP10#99/);
    expect(problems(mutate("G14", (c) => { (c.expect_relationship as { sections: string[] }).sections.push("SOP05#99"); }))).toMatch(/SOP05#99/);
  });
  it("a key fact that no expected section and no fixed string can satisfy", () => expect(problems(mutate("G01", (c) => { c.key_facts.push(["zebra crossing"]); }))).toMatch(/G01: key fact \[zebra crossing\] matches no expected section/));
  it("a forbidden pattern that matches an expected section", () => expect(problems(mutate("G01", (c) => { c.forbidden = ["12:00 pm"]; }), { ...probes, G01: "12:00 pm" })).toMatch(/G01: forbidden pattern 12:00 pm matches allowed section SOP01#3/));
  it("a forbidden pattern that matches a fixed string", () => expect(problems(mutate("G20", (c) => { c.forbidden = ["could not find this"]; }), { ...probes, G20: "could not find this" })).toMatch(/matches a fixed string/));
  it("a forbidden list that misses its probe, and a missing probe", () => {
    expect(problems(golden, { ...probes, G03: "three cars are fine" })).toMatch(/G03: no forbidden pattern catches its probe/);
    const { G03: _drop, ...rest } = probes; void _drop;
    expect(problems(golden, rest)).toMatch(/G03: has forbidden patterns but no positive probe/);
    expect(problems(golden, { ...probes, G01: "anything" })).toMatch(/G01: has a probe but an empty forbidden list/);
    expect(problems(golden, { ...probes, G99: "x" })).toMatch(/probe for unknown case G99/);
  });
  it("a global forbidden pattern appearing on a line of the corpus", () => {
    const bad = parseSopMarkdown("# SOP 01: T\n\n## 1. A\n\nCall the office on 555-123-4567 for help.\n", "01-x.md");
    expect(run(golden, probes, [bad, ...corpus.slice(1)]).problems.join("\n")).toMatch(/global forbidden pattern .* matches SOP01#1/);
  });
  it("structural problems: missing field, duplicate id, bad status, bad regex, wrong holdout set, bad relationship", () => {
    const copy = structuredClone(golden);
    delete (copy[0] as Partial<GoldenCase>).question;
    copy[1].id = "G01";
    copy[2].expected_status = ["maybe"];
    copy[3].key_facts[0] = ["(unclosed"];
    copy[4].holdout = !copy[4].holdout;
    copy[13].expect_relationship = { types: ["contradiction"] };
    const text = run(copy).problems.join("\n");
    for (const re of [/G01: missing field\(s\) question/, /G01: duplicate id/, /unknown status maybe/, /pattern does not compile/, /holdout set is/, /malformed expect_relationship/]) expect(text).toMatch(re);
  });
});

describe("fixed strings", () => {
  it("include the abstention opening, the role notice, the not-covered sentences, banners and recommendations (normalized)", () => {
    const f = fixedStrings(corpus).join("\n");
    for (const s of ["could not find this in the harbor and pine sops", "can't verify anyone's role", "not stated in the sops", "conflict between sops", "ambiguous between sops", "escalate to the sop owners"]) expect(f).toContain(s);
  });
});
