import "./env";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import path from "node:path";
import { appEnv } from "@/lib/env";
import { fakeEmbedder, openAiEmbedder, type Embedder } from "@/lib/ingest/embed";
import { K_FTS, K_OUT, K_VEC, retrievalConfig } from "@/lib/rag/config";
import { confidenceGate, runHybridSearch } from "@/lib/rag/retrieve";
import {
  docPrecisionAt, isAbstentionPositive, isAnswerable, keywordAndKeys, keywordOrKeys, macro, pooled, recallAt,
  type GoldenCase, type Recall,
} from "@/lib/rag/retrieval-metrics";
import { scriptAdminClient } from "./admin-client";

// A6 "Retrieval validation". Rewrite-free retrieval over every golden case with a question.
//   npm run retrieval-eval                      real embeddings (needs OPENAI_API_KEY); writes eval/results/retrieval.md
//   npm run retrieval-eval -- --fake-embeddings local plumbing run; writes eval/results/retrieval.local-fake.md
// With fake embeddings only the keyword (lexical) arm is meaningful. Everything that depends on cosine or the
// vector ranking (hybrid recall, doc-precision, gate firing) is reported as NOT EVALUATED, never as a result.
const WIDE = 1000;
const fmt = (x: number | null, d = 3) => (x === null ? "n/a" : x.toFixed(d));

interface CaseResult {
  id: string; holdout: boolean; answerable: boolean; abstention: boolean; expected: string[];
  orRecall: Recall; andRecall: Recall; andOverflow: boolean;
  hybridRecall: Recall | null; docPrec: Recall | null; topCosine: number | null; maxLexCov: number;
  gateFired: boolean | null; gateCannotFire: boolean;
}

async function main() {
  const fake = process.argv.includes("--fake-embeddings");
  const env = appEnv();
  const url = process.env.SUPABASE_URL ?? process.env.NEXT_PUBLIC_SUPABASE_URL ?? "";
  if (env === "production") throw new Error("retrieval-eval refuses to run with APP_ENV=production");
  if (process.env.PROD_SUPABASE_URL && url === process.env.PROD_SUPABASE_URL) {
    throw new Error("retrieval-eval refuses to run against PROD_SUPABASE_URL");
  }
  let embedder: Embedder;
  if (fake) embedder = fakeEmbedder();
  else {
    if (!process.env.OPENAI_API_KEY) {
      console.error("BLOCKED: OPENAI_API_KEY is not set. Real retrieval evaluation needs OpenAI embeddings and a " +
        "Supabase project ingested with real embeddings. Use --fake-embeddings for a local plumbing run.");
      process.exit(2);
    }
    embedder = openAiEmbedder({ apiKey: process.env.OPENAI_API_KEY, model: process.env.OPENAI_EMBEDDING_MODEL ?? "text-embedding-3-small" });
  }
  const golden = JSON.parse(readFileSync(path.resolve(__dirname, "../eval/golden.json"), "utf8")) as GoldenCase[];
  const cases = golden.filter((c) => c.question);
  const cfg = retrievalConfig();
  const admin = scriptAdminClient(); // service role may execute hybrid_search; the function filters active rows itself
  const embeddings = await embedder.embed(cases.map((c) => c.question));

  const results: CaseResult[] = [];
  for (const [i, c] of cases.entries()) {
    const emb = embeddings[i];
    const std = await runHybridSearch(admin, { queryText: c.question, embedding: emb, kVec: K_VEC, kFts: K_FTS, kOut: K_OUT });
    const orRows = await runHybridSearch(admin, { queryText: c.question, embedding: emb, kVec: 1, kFts: K_FTS, kOut: WIDE });
    const andRows = await runHybridSearch(admin, { queryText: c.question, embedding: emb, kVec: 1, kFts: WIDE, kOut: WIDE });
    const gate = confidenceGate(std, cfg);
    const stdKeys = std.map((r) => r.section_key);
    const and = keywordAndKeys(andRows);
    results.push({
      id: c.id, holdout: c.holdout, answerable: isAnswerable(c), abstention: isAbstentionPositive(c),
      expected: c.expected_sections,
      orRecall: recallAt(keywordOrKeys(orRows), c.expected_sections, 20),
      andRecall: recallAt(and.keys, c.expected_sections, 20), andOverflow: and.overflow,
      hybridRecall: fake ? null : recallAt(stdKeys, c.expected_sections, K_OUT),
      docPrec: fake ? null : docPrecisionAt(stdKeys, c.expected_sections, 5),
      topCosine: fake ? null : gate.topCosine, maxLexCov: gate.maxLexCov,
      gateFired: fake ? null : gate.lowConfidence,
      gateCannotFire: gate.maxLexCov > cfg.abstainMaxLexCov,
    });
  }

  const withExp = (r: CaseResult) => r.expected.length > 0;
  const nonHold = results.filter((r) => !r.holdout);
  const stat = (rs: CaseResult[], f: (r: CaseResult) => Recall | null) => {
    const xs = rs.filter(withExp).map(f).filter((x): x is Recall => x !== null);
    return { macro: macro(xs), pooled: pooled(xs) };
  };
  const label = fake ? "LOCAL PLUMBING RUN: FAKE EMBEDDINGS" : "REAL EMBEDDINGS";
  const nh = nonHold.filter(withExp);
  const answerable = nonHold.filter((r) => r.answerable);
  const orNH = stat(nonHold, (r) => r.orRecall);
  const lines: string[] = [];
  const p = (s = "") => lines.push(s);

  p(`# Retrieval evaluation (${label})`);
  p();
  p(`Date: ${new Date().toISOString()}  |  APP_ENV: ${env}  |  embedder: ${embedder.model}  |  ` +
    `RETRIEVAL_MIN_SIM ${cfg.minSim}, RETRIEVAL_ABSTAIN_MAX_LEXCOV ${cfg.abstainMaxLexCov}`);
  p(`Cases: ${results.length} with a question (${nonHold.length} non-holdout, ${results.length - nonHold.length} holdout).`);
  p();
  if (fake) {
    p("> **Not a semantic result.** Embeddings are deterministic fakes. Only the keyword (lexical) arm is meaningful here: it");
    p("> depends on `tsv` and the query text, not on embeddings. Hybrid recall, doc-precision, cosine and gate firing");
    p("> are NOT EVALUATED. The formal gates against hp-dev with real embeddings are BLOCKED until credentials exist.");
    p();
  }
  p("## Gates (non-holdout unless stated)");
  p();
  p("| Gate | Target | Measured | Status |");
  p("| --- | --- | --- | --- |");
  const orGate = orNH.macro === null ? null : orNH.macro >= 0.9;
  p(`| Keyword arm OR recall@20 (macro) | >= 0.90 | ${fmt(orNH.macro)} (pooled ${fmt(orNH.pooled)}) | ` +
    `${orGate === null ? "NOT RUN" : (orGate ? "PASS" : "FAIL")}${fake ? " (lexical, local stack; formal hp-dev run BLOCKED)" : ""} |`);
  const hyb = stat(nonHold.filter((r) => r.answerable), (r) => r.hybridRecall);
  p(`| Hybrid recall@12, answerable | >= 0.95 | ${fake ? "n/a" : `${fmt(hyb.macro)} (pooled ${fmt(hyb.pooled)})`} | ` +
    `${fake ? "BLOCKED (needs real embeddings)" : (hyb.macro !== null && hyb.macro >= 0.95 ? "PASS" : "FAIL")} |`);
  const cannot = answerable.filter((r) => r.gateCannotFire).length;
  const fired = answerable.filter((r) => r.gateFired === true).map((r) => r.id);
  p(`| Confidence gate never fires on an answerable case | 0 fired | ` +
    (fake ? `${cannot}/${answerable.length} cannot fire (lex_cov > ${cfg.abstainMaxLexCov}); rest need real cosine` :
      `${fired.length} fired${fired.length ? ` (${fired.join(", ")})` : ""}`) + ` | ` +
    `${fake ? (cannot === answerable.length ? "PASS (lexical guarantee)" : "BLOCKED (needs real embeddings)") : (fired.length ? "FAIL" : "PASS")} |`);
  const dp = stat(nonHold, (r) => r.docPrec);
  p(`| Hybrid doc-precision@5 (reported) | >= 0.50 target | ${fake ? "n/a" : `${fmt(dp.macro)} (pooled ${fmt(dp.pooled)})`} | ` +
    `${fake ? "BLOCKED (needs real embeddings)" : "reported"} |`);
  p();
  p("## Keyword arm recall@20 (lexical)");
  p();
  p("| Form | Overall macro | Overall pooled | Non-holdout macro | Non-holdout pooled |");
  p("| --- | --- | --- | --- | --- |");
  for (const [name, f] of [["OR", (r: CaseResult) => r.orRecall], ["AND (for the record)", (r: CaseResult) => r.andRecall]] as const) {
    const all = stat(results, f), nh2 = stat(nonHold, f);
    p(`| ${name} | ${fmt(all.macro)} | ${fmt(all.pooled)} | ${fmt(nh2.macro)} | ${fmt(nh2.pooled)} |`);
  }
  p();
  p("AND form is derived from lex_cov = 1 (hybrid_search does not expose the AND ranking); if more than 20 sections match, " +
    "its order approximates the AND ranking by the OR ranking.");
  if (!fake) {
    p();
    p("## Hybrid recall@12 and doc-precision@5");
    p();
    p("| Scope | Recall@12 macro | Recall@12 pooled | Doc-precision@5 macro | Doc-precision@5 pooled |");
    p("| --- | --- | --- | --- | --- |");
    for (const [name, rs] of [["Overall", results], ["Non-holdout", nonHold]] as const) {
      const h = stat(rs, (r) => r.hybridRecall), d = stat(rs, (r) => r.docPrec);
      p(`| ${name} | ${fmt(h.macro)} | ${fmt(h.pooled)} | ${fmt(d.macro)} | ${fmt(d.pooled)} |`);
    }
  }
  p();
  p("## Per case");
  p();
  p("| Case | Holdout | Kind | OR kw@20 | AND kw@20 | Hybrid@12 | Doc-prec@5 | Top cosine | Max lex_cov | Gate fired |");
  p("| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |");
  const rc = (r: Recall | null) => (r === null ? "n/a" : r.total ? `${r.found}/${r.total}` : "-");
  for (const r of results) {
    p(`| ${r.id} | ${r.holdout ? "yes" : "no"} | ${r.answerable ? "answerable" : "abstain"}${r.abstention ? " (+)" : ""} | ` +
      `${rc(r.orRecall)} | ${rc(r.andRecall)}${r.andOverflow ? "*" : ""} | ${rc(r.hybridRecall)} | ` +
      `${r.docPrec ? `${r.docPrec.found}/${r.docPrec.total}` : "n/a"} | ${fmt(r.topCosine)} | ${fmt(r.maxLexCov, 2)} | ` +
      `${r.gateFired === null ? (r.gateCannotFire ? "cannot (lex_cov)" : "not evaluated") : (r.gateFired ? "yes" : "no")} |`);
  }
  p();
  p("`(+)` = abstention positive (expected_status exactly ['not_covered']). `*` = AND matched more than 20 sections.");
  void nh;

  const outDir = path.resolve(__dirname, "../eval/results");
  mkdirSync(outDir, { recursive: true });
  const stem = fake ? "retrieval.local-fake" : "retrieval";
  writeFileSync(path.join(outDir, `${stem}.md`), lines.join("\n") + "\n");
  writeFileSync(path.join(outDir, `${stem}.json`), JSON.stringify({ label, embedder: embedder.model, cfg, results }, null, 2) + "\n");
  console.log(lines.join("\n"));
  console.log(`\nwrote eval/results/${stem}.md`);
}
main().catch((e) => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
