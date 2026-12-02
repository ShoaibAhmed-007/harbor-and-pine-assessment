import "../scripts/env";
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { createClient } from "@supabase/supabase-js";
import { appEnv } from "@/lib/env";
import { applyIngestion, softDelete } from "@/lib/ingest/apply";
import { checkIndex } from "@/lib/ingest/check-index";
import { makeEvalEmbedder } from "@/lib/eval/embedder";
import { parseSopMarkdown } from "@/lib/ingest/parse";
import { chatModelFromEnv } from "@/lib/rag/generate";
import { verifierModelFromEnv } from "@/lib/rag/verifier";
import { EMBED_TIMEOUT_MS, runPipelineWithDeadline } from "@/lib/rag/pipeline";
import { getSources } from "@/lib/chat/sources";
import { parseEvalArgs } from "@/lib/eval/args";
import { BudgetGuard } from "@/lib/eval/budget";
import { Ledger } from "@/lib/eval/ledger";
import { askPersisted } from "@/lib/eval/persisted-ask";
import { renderLifecycle, runLifecycle, type Currency } from "@/lib/eval/lifecycle";
import { isExtraPhase } from "@/lib/eval/plan";
import { configFingerprint, preflight } from "@/lib/eval/preflight";
import { redactHosts } from "@/lib/eval/redact";
import { runRewriteSmoke } from "@/lib/eval/rewrite-smoke";
import { scriptAdminClient } from "../scripts/admin-client";

// The two phases that are OUTSIDE the approved evaluation schedule: G33/G34 on hp-dev and the two-turn rewrite smoke. Both make real model
// calls, so they need the user's explicit approval, given as --approved-extra=<phase>:<question-runs>:<model-calls> and recorded in the ledger.
//   npm run eval-lifecycle       -> eval/extras.ts --phase=lifecycle --approved-extra=lifecycle:3:9      (add the flag yourself)
//   npm run eval-rewrite-smoke   -> eval/extras.ts --phase=rewrite-smoke --approved-extra=rewrite-smoke:2:7
// Same sequence as `npm run eval`: offline preflight, ledger lock, sign-in, check-index before, run under the budget guard, check-index after.
const root = path.resolve(__dirname, "..");
async function main() {
  const p = parseEvalArgs(process.argv.slice(2));
  if (!p.ok) { console.error(p.error); process.exit(2); }
  const a = p.args, phase = a.phase;
  if (!phase || !isExtraPhase(phase)) { console.error("this command runs the lifecycle or rewrite-smoke phase only (use --phase=lifecycle|rewrite-smoke)"); process.exit(2); }
  const golden = JSON.parse(readFileSync(path.join(root, "eval/golden.json"), "utf8"));
  const pf = preflight({ phase, runs: null, ids: null, approvedExtra: a.approvedExtra, env: process.env, golden, variants: [] });
  if (!pf.ok) { console.error("PREFLIGHT FAILED (no network was used, nothing was written):"); for (const x of pf.problems) console.error(`  - ${x}`); process.exit(2); }
  const { plan, prices, caps } = pf;
  console.error(`preflight OK: phase ${phase}, ${plan.plannedRuns} question-runs, at most ${plan.maxModelCalls} model calls, ${plan.embeddingRequests} embedding requests; ledger head ${plan.ledgerHead.slice(0, 12)}`);
  if (a.preflightOnly) { console.error("--preflight-only: stopping before any network or ledger activity."); return; }

  const env = appEnv(), url = process.env.NEXT_PUBLIC_SUPABASE_URL!;
  let ledger: Ledger;
  try { ledger = Ledger.open(); } catch (e) { console.error(`REFUSED: ${e instanceof Error ? e.message : "ledger"}`); process.exit(2); }
  let open = false;
  try {
    const admin = scriptAdminClient();
    const supabase = createClient(url, process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!, { auth: { persistSession: false, autoRefreshToken: false } });
    const signed = await supabase.auth.signInWithPassword({ email: process.env.EVAL_EMAIL!, password: process.env.EVAL_PASSWORD! });
    if (signed.error) { console.error("BLOCKED: the eval user could not sign in"); process.exitCode = 2; return; }
    const before = await checkIndex(admin, env);
    if (before.length) { console.error("BLOCKED: check-index failed before the run:"); before.forEach((x) => console.error(`  - ${redactHosts(x)}`)); process.exitCode = 2; return; }

    const guard = new BudgetGuard({ ledger, phase, prices, caps });
    const embedder = guard.wrapEmbedder(makeEvalEmbedder({ apiKey: process.env.OPENAI_API_KEY!, model: process.env.OPENAI_EMBEDDING_MODEL || "text-embedding-3-small", timeoutMs: EMBED_TIMEOUT_MS }));
    const model = guard.wrapChat(chatModelFromEnv()), verifier = guard.wrapVerifier(verifierModelFromEnv());
    ledger.phaseStart({ phase, plannedRuns: plan.plannedRuns, runsPerCase: 1, caseIds: plan.caseIds, config: configFingerprint(process.env), approvedExtra: a.approvedExtra });
    open = true;
    const deps = { supabase, embedder, model, verifier };
    const sessions: string[] = [];
    const pipe = async (id: string, question: string, history: { role: "user" | "assistant"; content: string }[] = []) => {
      guard.beginRun(id, 0);
      try { return await runPipelineWithDeadline({ question, history }, deps); } finally { guard.endRun(); }
    };
    // Lifecycle questions are persisted like chat turns (a historical citation can only be opened if its row exists).
    const persisted = async (id: string, question: string) => {
      guard.beginRun(id, 0);
      try { const r = await askPersisted({ admin, userId: signed.data.user!.id, question, deps }); sessions.push(r.sessionId); return r.outcome; } finally { guard.endRun(); }
    };

    let text: string, pass: boolean, stopped: string | null;
    if (phase === "lifecycle") {
      const dir = path.join(root, "sops"), file = readdirSync(dir).filter((f) => f.startsWith("02-") && f.endsWith(".md"))[0];
      const fixture = parseSopMarkdown(readFileSync(path.join(root, "eval/fixtures/98-eval-umbrella-fixture.md"), "utf8"), "98-eval-umbrella-fixture.md");
      const rep = await runLifecycle({
        sop02: { filename: file, markdown: readFileSync(path.join(dir, file), "utf8") }, parse: parseSopMarkdown, fixture98: fixture,
        ingest: async (docs) => applyIngestion(admin, docs, { env, embedder, source: "folder" }),
        softDelete: async (keys) => { await softDelete(admin, keys); },
        checkIndex: () => checkIndex(admin, env), ask: persisted,
        activeSectionId: async (k) => (await admin.from("sop_sections").select("id").eq("section_key", k).eq("is_active", true).limit(1)).data?.[0]?.id ?? null,
        inactiveAmong: async (ids) => ids.length ? ((await admin.from("sop_sections").select("id, is_active").in("id", ids)).data ?? []).filter((r) => !r.is_active).map((r) => r.id as string) : [],
        currency: async (id): Promise<Currency> => (await getSources(supabase, [id]))[0]?.currency.state ?? "unavailable",
        latestVersion: async (k) => (await admin.from("sop_documents").select("version").eq("doc_key", k).order("version", { ascending: false }).limit(1)).data?.[0]?.version ?? null,
        stopReason: () => guard.tripped,
      });
      text = renderLifecycle(rep, "REAL RUN (hp-dev)"); pass = rep.pass; stopped = rep.stopped;
    } else {
      const rep = await runRewriteSmoke({ ask: pipe, stopReason: () => guard.tripped });
      text = ["# Rewrite smoke (two turns)", "", "**REAL RUN (hp-dev)**", "", rep.stopped ? `**STOPPED BY A HARD LIMIT: ${rep.stopped}.**` : `Result: **${rep.pass ? "PASS" : "FAIL"}**`, "",
        "| Step | Result | Detail |", "| --- | --- | --- |", ...rep.steps.map((s) => `| ${s.name} | ${s.ok ? "PASS" : "FAIL"} | ${s.detail ?? ""} |`), ""].join("\n");
      pass = rep.pass; stopped = rep.stopped;
    }
    for (const id of sessions) await supabase.from("chat_sessions").delete().eq("id", id);     // the eval user's own test conversations
    ledger.phaseEnd(phase, stopped ? "stopped" : "complete", stopped); open = false;
    const after = await checkIndex(admin, env);
    text += `\n- check-index after the run: ${after.length ? `FAILED (${after.length} problem(s))` : "OK"}\n- Usage (application-side estimate, not billing): ${JSON.stringify(guard.usage)}\n- Ledger head: ${ledger.state().head}\n`;
    const dir = path.resolve(a.out ?? path.join(root, "eval/results", phase));
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, `${phase}.md`), redactHosts(text));
    console.log(redactHosts(text));
    process.exitCode = stopped ? 3 : pass && !after.length ? 0 : 1;
  } finally {
    if (open) { try { ledger.phaseEnd(phase, "failed", "the run ended with an exception"); } catch { /* ledger unavailable */ } }
    ledger.close();
  }
}
main().catch((e) => { console.error(e instanceof Error ? e.message : "evaluation failed"); process.exit(1); });
