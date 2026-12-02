import { existsSync } from "node:fs";
import type { GoldenCase } from "@/lib/rag/retrieval-metrics";
import { retrievalConfig, tier2Config } from "@/lib/rag/config";
import { chatTemperatureFromEnv } from "@/lib/rag/generate";
import { verifierReasoningEffortFromEnv } from "@/lib/rag/verifier";
import { APPROVED_PLAN, EXTRA_PHASES, assertHoldoutPurity, fixtureIngestions, isExtraPhase, selectCases, type Phase } from "./plan";
import { DEFAULT_LEDGER_PATH, Ledger, LedgerCorruptError, admissionProblems } from "./ledger";
import type { Caps, Prices } from "./budget";
import { trustedClientConfigured } from "../../scripts/admin-client";

// E3: the complete OFFLINE preflight. It runs before any sign-in, database read, ledger lock or network activity, validates every
// setting a real evaluation needs, and reports problems by variable NAME only (never a value). If it finds anything the run does not
// start. `--preflight-only` prints the plan and stops here.
type Env = Record<string, string | undefined>;
const set = (env: Env, k: string) => (env[k] ?? "").trim() !== "";
const REF = /^[a-z0-9]{10,30}$/;
const host = (u: string | undefined) => { try { return u ? new URL(u.trim()).host.toLowerCase() : null; } catch { return null; } };

export const BUDGET_ENV = {
  maxUsd: "EVAL_MAX_USD", maxTokens: "EVAL_MAX_TOKENS",
  prices: { chatIn: "EVAL_PRICE_CHAT_IN_PER_M", chatOut: "EVAL_PRICE_CHAT_OUT_PER_M", verifierIn: "EVAL_PRICE_VERIFIER_IN_PER_M", verifierOut: "EVAL_PRICE_VERIFIER_OUT_PER_M", embedIn: "EVAL_PRICE_EMBED_PER_M" },
} as const;

const positive = (env: Env, k: string): number | null => { const v = Number(env[k]); return set(env, k) && Number.isFinite(v) && v > 0 ? v : null; };

// Reads and validates the budget settings. Every one is REQUIRED: this code has no default prices and no default caps.
export function budgetFromEnv(env: Env): { ok: true; prices: Prices; caps: Caps } | { ok: false; problems: string[] } {
  const problems: string[] = [];
  const need = (k: string) => { const v = positive(env, k); if (v === null) problems.push(`${k} must be a positive number (set by the operator; this code has no default)`); return v ?? 0; };
  const maxUsd = need(BUDGET_ENV.maxUsd);
  const maxTokens = need(BUDGET_ENV.maxTokens);
  if (maxTokens && !Number.isInteger(maxTokens)) problems.push(`${BUDGET_ENV.maxTokens} must be a whole number`);
  const p = BUDGET_ENV.prices;
  const prices: Prices = { chatIn: need(p.chatIn), chatOut: need(p.chatOut), verifierIn: need(p.verifierIn), verifierOut: need(p.verifierOut), embedIn: need(p.embedIn) };
  return problems.length ? { ok: false, problems } : { ok: true, prices, caps: { maxUsd, maxTokens } };
}

export function environmentProblems(env: Env): string[] {
  const p: string[] = [];
  const appEnv = (env.APP_ENV ?? "development").trim();
  if (appEnv !== "development" && appEnv !== "eval") p.push("APP_ENV must be development or eval");
  const url = host(env.NEXT_PUBLIC_SUPABASE_URL);
  if (!url) p.push("NEXT_PUBLIC_SUPABASE_URL is missing or not a valid URL");
  if (!set(env, "PROD_SUPABASE_URL")) p.push("PROD_SUPABASE_URL must be set so the production prohibition can be checked");
  else if (!host(env.PROD_SUPABASE_URL)) p.push("PROD_SUPABASE_URL is not a valid URL");
  else if (url && url === host(env.PROD_SUPABASE_URL)) p.push("NEXT_PUBLIC_SUPABASE_URL equals PROD_SUPABASE_URL (the evaluation never runs against production)");
  if (set(env, "PROD_PROJECT_REF") && url && url.startsWith(`${env.PROD_PROJECT_REF!.trim().toLowerCase()}.`)) p.push("NEXT_PUBLIC_SUPABASE_URL is the production project");
  const ref = (env.HP_DEV_PROJECT_REF ?? "").trim();
  if (!ref) p.push("HP_DEV_PROJECT_REF must be set so hp-dev is positively identified");
  else if (!REF.test(ref)) p.push("HP_DEV_PROJECT_REF is not a valid project reference");
  else if (url && url !== `${ref}.supabase.co`) p.push("NEXT_PUBLIC_SUPABASE_URL is not the configured hp-dev project");
  if (set(env, "TEST_JWT_SECRET") || set(env, "TEST_SERVICE_JWT")) p.push("local-stack test credentials (TEST_*) are set: a real evaluation must not run with them");
  if (set(env, "SUPABASE_URL") && host(env.SUPABASE_URL) !== url) p.push("SUPABASE_URL differs from NEXT_PUBLIC_SUPABASE_URL");
  if (!set(env, "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY")) p.push("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY is not set");
  if (!trustedClientConfigured({ ...env, TEST_SERVICE_JWT: undefined })) p.push("the trusted (secret-key) client credential is not set (fixture ingestion and check-index need it; see .env.example)");
  if (!set(env, "OPENAI_API_KEY")) p.push("OPENAI_API_KEY is not set");
  if (set(env, "OPENAI_BASE_URL")) p.push("OPENAI_BASE_URL is set: a real evaluation talks to the real provider (unset it; it is for local fakes only)");
  if (!set(env, "OPENAI_CHAT_MODEL")) p.push("OPENAI_CHAT_MODEL is not set");
  try { chatTemperatureFromEnv(env); } catch { p.push("OPENAI_CHAT_TEMPERATURE is invalid (use 0, omit, or leave it unset)"); }
  if (!set(env, "OPENAI_VERIFIER_MODEL")) p.push("OPENAI_VERIFIER_MODEL is not set");
  try { verifierReasoningEffortFromEnv(env); } catch { p.push("OPENAI_VERIFIER_REASONING_EFFORT is missing or not a supported value"); }
  if (set(env, "OPENAI_EMBEDDING_MODEL") && env.OPENAI_EMBEDDING_MODEL!.trim() !== "text-embedding-3-small") p.push("OPENAI_EMBEDDING_MODEL must be text-embedding-3-small (the corpus is embedded with it, 1536 dimensions)");
  if (!set(env, "EVAL_EMAIL") || !env.EVAL_EMAIL!.includes("@")) p.push("EVAL_EMAIL is not set to an email address");
  if (!set(env, "EVAL_PASSWORD")) p.push("EVAL_PASSWORD is not set");
  try { retrievalConfig(env); } catch { p.push("RETRIEVAL_MIN_SIM or RETRIEVAL_ABSTAIN_MAX_LEXCOV is invalid"); }
  try { tier2Config(env); } catch { p.push("TIER2_BAND_MAX_SIM or TIER2_MAX_TOKENS is invalid"); }
  return p;
}

// The non-secret configuration recorded in the ledger at phase start, so the final evaluation can be tied to what was tuned.
export function configFingerprint(env: Env): Record<string, string | number | null> {
  const r = (() => { try { return retrievalConfig(env); } catch { return null; } })();
  const t = (() => { try { return tier2Config(env); } catch { return null; } })();
  return {
    chat_model: env.OPENAI_CHAT_MODEL?.trim() ?? null, chat_temperature: (env.OPENAI_CHAT_TEMPERATURE ?? "").trim() || "0",
    verifier_model: env.OPENAI_VERIFIER_MODEL?.trim() ?? null, verifier_effort: env.OPENAI_VERIFIER_REASONING_EFFORT?.trim() ?? null,
    embedding_model: env.OPENAI_EMBEDDING_MODEL?.trim() || "text-embedding-3-small",
    retrieval_min_sim: r?.minSim ?? null, retrieval_abstain_max_lexcov: r?.abstainMaxLexCov ?? null,
    tier2_band_max_sim: t?.bandMaxSim ?? null, tier2_max_tokens: t?.maxTokens ?? null,
  };
}

export interface PreflightInput {
  phase: Phase; runs: number | null; ids: string[] | null; approvedExtra: string | null;
  env: Env; golden: GoldenCase[]; variants: GoldenCase[]; ledgerPath?: string;
}
export interface PreflightPlan {
  phase: Phase; caseIds: string[]; runsPerCase: number; plannedRuns: number; fixtureIngestions: number;
  maxModelCalls: number; maxModelCallsPerRun: number; embeddingRequests: number; ledgerHead: string; remaining: { modelCalls: number | null; questionRuns: number | null };
}
export type PreflightResult = { ok: true; plan: PreflightPlan; prices: Prices; caps: Caps } | { ok: false; problems: string[] };

export function preflight(i: PreflightInput): PreflightResult {
  const problems: string[] = [];
  const phase = i.phase;
  const sel = selectCases(phase === "lifecycle" || phase === "rewrite-smoke" ? "baseline" : phase, i.golden, i.variants, { runs: i.runs, ids: i.ids });
  let caseIds: string[] = [], runsPerCase = 0, plannedRuns = 0, fixtures = 0;
  if (isExtraPhase(phase)) {
    const x = EXTRA_PHASES[phase];
    caseIds = phase === "lifecycle" ? ["G33", "G34a", "G34b"] : ["R1", "R2"];
    runsPerCase = 1; plannedRuns = x.questionRuns;
  } else if (!sel.ok) problems.push(sel.error);
  else {
    caseIds = sel.cases.map((g) => g.id); runsPerCase = sel.runsPerCase; plannedRuns = sel.plannedRuns; fixtures = fixtureIngestions(sel.cases);
    try { assertHoldoutPurity(phase, sel.cases); } catch (e) { problems.push(e instanceof Error ? e.message : "holdout purity violated"); }
  }
  problems.push(...environmentProblems(i.env));
  const b = budgetFromEnv(i.env);
  if (!b.ok) problems.push(...b.problems);

  const ledgerPath = i.ledgerPath ?? DEFAULT_LEDGER_PATH;
  let head = "(none)";
  let remaining: PreflightPlan["remaining"] = { modelCalls: null, questionRuns: null };
  if (existsSync(`${ledgerPath}.lock`)) problems.push("the evaluation ledger is locked (another evaluation is running, or one crashed)");
  try {
    const st = Ledger.peek(ledgerPath);
    head = st.head;
    problems.push(...admissionProblems(st, phase, plannedRuns, i.approvedExtra));
    remaining = isExtraPhase(phase)
      ? { modelCalls: EXTRA_PHASES[phase].modelCalls - (st.extraModelCalls[phase] ?? 0), questionRuns: EXTRA_PHASES[phase].questionRuns - (st.runsByPhase[phase] ?? 0) }
      : { modelCalls: APPROVED_PLAN.totalModelCalls - st.mainModelCalls, questionRuns: APPROVED_PLAN.totalQuestionRuns - (["baseline", "iterate", "final", "injection"] as const).reduce((n, k) => n + (st.runsByPhase[k] ?? 0), 0) };
  } catch (e) { problems.push(e instanceof LedgerCorruptError ? e.message : "the evaluation ledger could not be read"); }

  if (problems.length || !b.ok) return { ok: false, problems };
  const maxModelCalls = Math.min(plannedRuns * APPROVED_PLAN.maxModelCallsPerRun, remaining.modelCalls ?? Infinity);
  return { ok: true, prices: b.prices, caps: b.caps, plan: { phase, caseIds, runsPerCase, plannedRuns, fixtureIngestions: fixtures, maxModelCalls, maxModelCallsPerRun: APPROVED_PLAN.maxModelCallsPerRun,
    embeddingRequests: plannedRuns + fixtures, ledgerHead: head, remaining } };
}
