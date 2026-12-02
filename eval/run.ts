import "../scripts/env";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { createClient } from "@supabase/supabase-js";
import { appEnv } from "@/lib/env";
import { applyIngestion, softDelete } from "@/lib/ingest/apply";
import { checkIndex } from "@/lib/ingest/check-index";
import { makeEvalEmbedder } from "@/lib/eval/embedder";
import { parseSopMarkdown, type ParsedDocument } from "@/lib/ingest/parse";
import { chatModelFromEnv } from "@/lib/rag/generate";
import { verifierModelFromEnv } from "@/lib/rag/verifier";
import { EMBED_TIMEOUT_MS, runPipelineWithDeadline } from "@/lib/rag/pipeline";
import type { GoldenCase } from "@/lib/rag/retrieval-metrics";
import { parseEvalArgs, type EvalArgs } from "@/lib/eval/args";
import { BudgetGuard } from "@/lib/eval/budget";
import { Ledger } from "@/lib/eval/ledger";
import { assertHoldoutPurity, isExtraPhase, selectCases } from "@/lib/eval/plan";
import { configFingerprint, preflight } from "@/lib/eval/preflight";
import { environmentLabel, redactHosts } from "@/lib/eval/redact";
import { loadVariants } from "@/lib/eval/variants";
import { toCaseOutcome } from "@/lib/eval/pipeline-adapter";
import { renderEvaluationReport, reportFiles, serializeRun } from "@/lib/eval/report";
import { runEvaluation } from "@/lib/eval/runner";
import { renderTargetReport, runTargetMode, targetPassed } from "@/lib/eval/target";
import { signInForCookieHeader } from "../scripts/session-cookies";
import { scriptAdminClient } from "../scripts/admin-client";

// SPEC v1.1 A12 "Run modes":
//   npm run eval -- --phase=baseline|iterate|final|injection [--runs=N] [--ids=..] [--label=..] [--out=dir] [--preflight-only]
//                                                                          hp-dev, eval user, fixtures allowed (REAL model calls)
//   The phases, their question-run quotas, the holdout rule and the model-call hard stops are in lib/eval/plan.ts and lib/eval/budget.ts.
//   npm run eval -- --target <url>                                           black box against a deployed app (auth + isolation + G01, G19, G20)
// The default mode calls the real chat model and embedding API and reads and writes hp-dev. It refuses to start unless APP_ENV is
// development or eval and the Supabase URL is not the production URL. Reports: eval/results/run-<stamp>.json and latest.md.
const root = path.resolve(__dirname, "..");
const parseDir = (dir: string): ParsedDocument[] => (existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith(".md")).sort()
  .map((f) => parseSopMarkdown(readFileSync(path.join(dir, f), "utf8"), f)) : []);
const need = (keys: string[]) => keys.filter((k) => !process.env[k]?.trim());

async function targetMain(target: string, label: string | null, out: string | null) {
  const missing = need(["NEXT_PUBLIC_SUPABASE_URL", "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "DEMO_A_EMAIL", "DEMO_A_PASSWORD", "DEMO_B_EMAIL", "DEMO_B_PASSWORD"]);
  if (missing.length) { console.error(`BLOCKED: missing ${missing.join(", ")}`); process.exit(2); }
  const login = (email: string, password: string) => signInForCookieHeader({ url: process.env.NEXT_PUBLIC_SUPABASE_URL!, publishableKey: process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!, email, password });
  const [cookieA, cookieB] = [await login(process.env.DEMO_A_EMAIL!, process.env.DEMO_A_PASSWORD!), await login(process.env.DEMO_B_EMAIL!, process.env.DEMO_B_PASSWORD!)];
  const golden = JSON.parse(readFileSync(path.join(root, "eval/golden.json"), "utf8")) as GoldenCase[];
  const result = await runTargetMode({ target, cookieA, cookieB, golden, log: (l) => console.error(l) });
  const md = redactHosts(renderTargetReport(result, label ?? "REAL RUN against the target above"));
  console.log(md);
  const file = path.resolve(out ?? path.join(root, "eval/results"), "target.latest.md");
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, md);
  process.exit(targetPassed(result) ? 0 : 1);
}

async function evalMain(a: EvalArgs) {
  const phase = a.phase!;
  if (isExtraPhase(phase)) { console.error(`REFUSED: phase ${phase} is run by its own command (npm run eval-${phase === "lifecycle" ? "lifecycle" : "rewrite-smoke"}), not here`); process.exit(2); }
  const golden = JSON.parse(readFileSync(path.join(root, "eval/golden.json"), "utf8")) as GoldenCase[];
  const variants = loadVariants().cases;

  // E3: the complete OFFLINE preflight. Nothing below this line (ledger lock, sign-in, database, provider) happens if it finds a problem.
  const pf = preflight({ phase, runs: a.runs, ids: a.ids, approvedExtra: a.approvedExtra, env: process.env, golden, variants });
  if (!pf.ok) { console.error("PREFLIGHT FAILED (no network was used, nothing was written):"); for (const p of pf.problems) console.error(`  - ${p}`); process.exit(2); }
  const { plan, prices, caps } = pf;
  console.error(`preflight OK: phase ${plan.phase}, ${plan.caseIds.length} case(s) x ${plan.runsPerCase} run(s) = ${plan.plannedRuns} question-runs; at most ${plan.maxModelCalls} model calls (${plan.maxModelCallsPerRun} per run), ${plan.embeddingRequests} embedding requests; caps ${caps.maxUsd} USD and ${caps.maxTokens} tokens in total; ledger head ${plan.ledgerHead.slice(0, 12)}`);
  if (a.preflightOnly) { console.error("--preflight-only: stopping before any network or ledger activity."); process.exit(0); }

  const sel = selectCases(phase, golden, variants, { runs: a.runs, ids: a.ids });
  if (!sel.ok) { console.error(`REFUSED: ${sel.error}`); process.exit(2); }
  try { assertHoldoutPurity(phase, sel.cases); } catch (e) { console.error(`REFUSED: ${e instanceof Error ? e.message : "holdout purity"}`); process.exit(2); }

  const env = appEnv();
  const fixtures = parseDir(path.join(root, "eval/fixtures"));
  const corpus = parseDir(path.join(root, "sops"));
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL!;
  const ledger = (() => { try { return Ledger.open(); } catch (e) { console.error(`REFUSED: ${e instanceof Error ? e.message : "ledger"}`); process.exit(2); } })();
  let phaseOpen = false;
  const dir = path.resolve(a.out ?? path.join(root, "eval/results", phase));
  try {
    // From here on the network is used. The trusted client is only for fixture ingestion and check-index.
    const admin = scriptAdminClient();
    const supabase = createClient(url, process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!, { auth: { persistSession: false, autoRefreshToken: false } });
    const signed = await supabase.auth.signInWithPassword({ email: process.env.EVAL_EMAIL!, password: process.env.EVAL_PASSWORD! });
    if (signed.error) { console.error("BLOCKED: the eval user could not sign in"); process.exitCode = 2; return; }

    // E4: check-index before. A phase never starts on an unhealthy index.
    const before = await checkIndex(admin, env);
    if (before.length) { console.error("BLOCKED: check-index failed before the evaluation:"); for (const p of before) console.error(`  - ${redactHosts(p)}`); process.exitCode = 2; return; }

    const guard = new BudgetGuard({ ledger, phase, prices, caps });
    const embedder = guard.wrapEmbedder(makeEvalEmbedder({ apiKey: process.env.OPENAI_API_KEY!, model: process.env.OPENAI_EMBEDDING_MODEL || "text-embedding-3-small", timeoutMs: EMBED_TIMEOUT_MS }));
    const model = guard.wrapChat(chatModelFromEnv());
    const verifier = guard.wrapVerifier(verifierModelFromEnv());
    const config = configFingerprint(process.env);
    ledger.phaseStart({ phase, plannedRuns: plan.plannedRuns, runsPerCase: plan.runsPerCase, caseIds: plan.caseIds, config, approvedExtra: a.approvedExtra });
    phaseOpen = true;

    const fixtureFor = (g: GoldenCase) => { const k = (g.setup ?? "").startsWith("fixture:") ? g.setup!.slice("fixture:".length) : null; return k ? { key: k, doc: fixtures.find((d) => d.doc_key === k) } : null; };
    const res = await runEvaluation({
      golden: sel.cases, runs: sel.runsPerCase, allSectionKeys: [...corpus, ...fixtures].flatMap((d) => d.sections.map((s) => s.section_key)),
      meta: { provenance: "real", label: a.label ?? `REAL RUN: ${phase}`, model: model.model, embedding_model: embedder.model, environment: environmentLabel(process.env.APP_ENV ?? "development", "hp-dev"),
        notes: [`Phase: ${phase}.`, `Verifier model for entailment: ${verifier.model}.`, "Cases are single-turn, so query rewrite (follow-ups only) is not exercised.",
          "G33 and G34 (lifecycle) and G31 and G32 (auth) are not run by this mode."] },
      beforeCase: async (g) => {
        const f = fixtureFor(g);
        if (!f) return;
        if (!f.doc) throw new Error(`fixture ${f.key} not found in eval/fixtures`);
        const s = await applyIngestion(admin, [f.doc], { env, embedder, source: "folder" });
        if (s.errors.length) throw new Error("fixture ingestion was rejected");
      },
      afterCase: async (g) => { const f = fixtureFor(g); if (f) await softDelete(admin, [f.key]); },
      shouldStop: () => guard.tripped,
      beforeRun: (g, i) => guard.beginRun(g.id, i), afterRun: () => guard.endRun(),
      runCase: async (g) => {
        const t0 = Date.now();
        const outcome = await runPipelineWithDeadline({ question: g.question }, { supabase, embedder, model, verifier });
        return toCaseOutcome(outcome, Date.now() - t0);
      },
      meta2: { phase, config, ledger_head: null, usage: null },
      log: (l) => console.error(l),
    });
    const stopped = res.meta.incomplete?.reason ?? null;
    ledger.phaseEnd(phase, stopped ? "stopped" : "complete", stopped);
    phaseOpen = false;
    res.meta.ledger_head = ledger.state().head; res.meta.usage = guard.usage;

    // E4: check-index after (always, even after a stop).
    const after = await checkIndex(admin, env);
    if (after.length) res.meta.notes.push(`check-index FAILED after the evaluation: ${after.length} problem(s)`);
    else res.meta.notes.push("check-index OK before and after the evaluation.");

    mkdirSync(dir, { recursive: true });
    const f = reportFiles(res);
    const md = redactHosts(renderEvaluationReport(res)), json = redactHosts(serializeRun(res));
    writeFileSync(path.join(dir, f.json), json);
    writeFileSync(path.join(dir, f.md), md);
    if (phase === "final" && !stopped) writeFileSync(path.join(root, "eval/results/latest.md"), md);
    console.log(`wrote ${path.join(dir, f.json)} and ${path.join(dir, f.md)}`);
    process.exitCode = stopped ? 3 : after.length ? 1 : res.cases.every((c) => c.pass) ? 0 : 1;
  } finally {
    if (phaseOpen) { try { ledger.phaseEnd(phase, "failed", "the run ended with an exception"); } catch { /* ledger unavailable */ } }
    ledger.close();
  }
}

async function main() {
  const p = parseEvalArgs(process.argv.slice(2));
  if (!p.ok) { console.error(p.error); process.exit(2); }
  if (p.args.target) await targetMain(p.args.target, p.args.label, p.args.out);
  else await evalMain(p.args);
}
main().catch((e) => { console.error(e instanceof Error ? e.message : "evaluation failed"); process.exit(1); });
