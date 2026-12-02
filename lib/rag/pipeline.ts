import type { SupabaseClient } from "@supabase/supabase-js";
import type { Embedder } from "@/lib/ingest/embed";
import { TIER2_MIN_REMAINING_MS, retrievalConfig, tier2Config, type RetrievalConfig, type Tier2Config } from "./config";
import { fetchCorpusContext, retrieve } from "./retrieve";
import { generateAnswer, type ChatModel } from "./generate";
import { finalizeAnswer, verifyStage1, type Dropped, type FailedClaim, type Stage1Result, type VerifyResult } from "./verify";
import { applyEntailment, buildEntailmentInput, relationshipId, validateEntailment } from "./entailment";
import type { EntailmentVerdict } from "./schema";
import { ENTAILMENT_TIMEOUT_MS, callEntailment, type VerifierModel } from "./verifier";
import { REWRITE_TIMEOUT_MS, rewriteQuery, type HistoryMessage } from "./rewrite";
import { REGENERATION_MIN_REMAINING_MS, asksThatLostAllClaims, buildFeedback, regenerationTrigger, relevantFailures, scopeFeedback } from "./regenerate";
import { settledAsks, tier2Trigger, type Tier2Reason } from "./tier2";
import { conflictFeedback, findConflictCandidates } from "./conflicts";
import { findOmissionCandidates, omissionFeedback } from "./completeness";
import { normalizeText } from "./normalize";
import { getCorpusScope } from "./masks";
import { makeEligibility, type Eligibility } from "./applicability";
import { isScopedProperty, propertyById } from "@/lib/shared/properties";
import type { PropertyScope } from "./scope";
import type { ContextSection, RetrievalResult } from "./types";
import type { VerifiedAnswer } from "./schema";

// M2 pipeline (A3 request flow after start_turn): rewrite (follow-ups only), embed, hybrid search, confidence gate, cross-reference
// expansion, generate (tier 1), stage 1 verification, stage 2 semantic entailment (A8), at most one regeneration, then, when A6 step 7
// applies, a controlled tier 2 over the full corpus with the same prompt, schema and verification; status.
// Nothing is returned before verification finishes. Infrastructure failures, including every entailment failure, are returned as
// `error` outcomes and are never converted into a normal not_covered answer.

export const DEADLINE_MS = 90_000;        // A10
export const EMBED_TIMEOUT_MS = 8_000;    // A10
export const ANSWER_TIMEOUT_MS = 30_000;  // A10
export { ENTAILMENT_TIMEOUT_MS, REWRITE_TIMEOUT_MS };   // A10 (15 s, 6 s)
export const MIN_ANSWER_BUDGET_MS = 2_000; // do not start a model call with less than this left

export interface PipelineLimits { deadlineMs: number; embedTimeoutMs: number; answerTimeoutMs: number; entailmentTimeoutMs: number; rewriteTimeoutMs: number }
export const DEFAULT_LIMITS: PipelineLimits = { deadlineMs: DEADLINE_MS, embedTimeoutMs: EMBED_TIMEOUT_MS, answerTimeoutMs: ANSWER_TIMEOUT_MS,
  entailmentTimeoutMs: ENTAILMENT_TIMEOUT_MS, rewriteTimeoutMs: REWRITE_TIMEOUT_MS };

export interface LlmCallLog {
  purpose: "embedding" | "answer" | "entailment" | "rewrite"; tier: number | null; model: string; prompt_tokens: number | null;
  completion_tokens: number | null; latency_ms: number; retrieval: Record<string, unknown> | null;
}
// A verifier judgement with its free-text reason. PRIVATE: persisted only in the server-only verification_reasons table, never in
// citations.verification or llm_calls.retrieval (both are readable by their owner through PostgREST).
export interface VerificationReasonRow {
  tier: 1 | 2; attempt: 1 | 2; claim_id: string; verdict: EntailmentVerdict; answers_ask: boolean; kept: boolean; missing: boolean; reason: string;
}
export type ErrorStage = "embedding" | "retrieval" | "generation" | "verification" | "entailment" | "deadline";
export type PipelineOutcome =
  | { kind: "answer"; answer: VerifiedAnswer; context: Map<string, ContextSection>; llmCalls: LlmCallLog[]; lowConfidence: boolean; dropped: Dropped[]; scope?: { propertyScope: PropertyScope; selectedProperty: string } | null;
      verificationReasons: VerificationReasonRow[] }
  | { kind: "error"; stage: ErrorStage; code: string; llmCalls: LlmCallLog[] };

// `property` is a canonical property id (validated by the chat route); absent or "all" = no property scope (the original behaviour).
export interface PipelineInput { question: string; history?: HistoryMessage[]; property?: string }
export interface PipelineDeps {
  supabase: SupabaseClient;    // user-scoped: retrieval and corpus reads go through RLS
  embedder: Embedder;
  model: ChatModel;
  verifier: VerifierModel;     // the verifier-class model for rewrite and stage 2 (A3); required: M2 never skips entailment
  config?: RetrievalConfig;
  tier2?: Tier2Config;
  limits?: Partial<PipelineLimits>;
  now?: () => number;
}

class StageError extends Error {
  constructor(public readonly stage: ErrorStage, public readonly code: string) { super(`${stage}:${code}`); this.name = "StageError"; }
}

function timebox<T>(p: Promise<T>, ms: number, stage: ErrorStage): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  const t = new Promise<never>((_, rej) => { timer = setTimeout(() => rej(new StageError(stage, "timeout")), Math.max(1, ms)); });
  return Promise.race([p, t]).finally(() => clearTimeout(timer));
}

export function summarizeDrops(dropped: Dropped[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const d of dropped) for (const f of d.failed.length ? d.failed : ["unspecified"]) out[`${d.item}:${f.split(":")[0]}`] = (out[`${d.item}:${f.split(":")[0]}`] ?? 0) + 1;
  return out;
}

function retrievalMeta(r: RetrievalResult, property: string | null): Record<string, unknown> {
  const direct = r.rows.map((x) => ({ section_key: x.section_key, rrf: x.rrf, vec_rank: x.vec_rank, fts_rank: x.fts_rank, cosine: x.cosine, lex_cov: x.lex_cov, via_xref: false }));
  const expanded = r.expanded.map((s) => ({ section_key: s.section_key, rrf: s.retrieval.rrf, vec_rank: s.retrieval.vec_rank, fts_rank: s.retrieval.fts_rank,
    cosine: s.retrieval.cosine, lex_cov: s.retrieval.lex_cov, via_xref: true }));
  return {
    gate: { low_confidence: r.gate.lowConfidence, top_cosine: r.gate.topCosine, max_lex_cov: r.gate.maxLexCov,
      min_sim: r.gate.minSim, abstain_max_lex_cov: r.gate.abstainMaxLexCov },
    results: [...direct, ...expanded],
    tier2_reason: null,
    ...(r.expansionFailed ? { xref_expansion: "failed" } : {}),
    ...(property ? { property_scope: { property, excluded_candidates: r.excludedByScope ?? 0 } } : {}),
  };
}

// The answer shown for a low-confidence abstention: one ask (the raw question), nothing verified, nothing invented.
export function lowConfidenceAnswer(question: string): VerifiedAnswer {
  return { asks: [{ id: "a1", question_span: question.trim().slice(0, 160) }], asker_role_claim: false, claims: [],
    relationships: [], not_covered: [], status: "not_covered" };
}

interface Attempt { verified: VerifyResult; stage1: Stage1Result; failedClaims: FailedClaim[]; answerRow: LlmCallLog }
type AttemptResult = { ok: true; attempt: Attempt } | { ok: false; stage: ErrorStage; code: string };
interface TierRun { final: Attempt; produced: boolean; firstAnswerRow: LlmCallLog }

export async function runPipeline(input: PipelineInput, deps: PipelineDeps): Promise<PipelineOutcome> {
  const limits = { ...DEFAULT_LIMITS, ...deps.limits };
  const now = deps.now ?? Date.now;
  const started = now();
  const remaining = () => limits.deadlineMs - (now() - started);
  const llmCalls: LlmCallLog[] = [];
  const reasons: VerificationReasonRow[] = [];
  const fail = (stage: ErrorStage, code: string): PipelineOutcome => ({ kind: "error", stage, code, llmCalls });
  const cfg = deps.config ?? retrievalConfig();
  const t2cfg = deps.tier2 ?? tier2Config();

  try {
    // --- A6 step 1: rewrite (follow-ups only). Any failure uses the raw question. ---
    let resolvedQuery: string | null = null;
    const history = (input.history ?? []).filter((m) => m.content.trim());
    if (history.length && remaining() >= MIN_ANSWER_BUDGET_MS) {
      const t0 = now();
      const budget = Math.min(limits.rewriteTimeoutMs, remaining());
      let outcome: string;
      let call: { model: string; promptTokens: number | null; completionTokens: number | null; latencyMs: number } | null = null;
      try {
        const r = await timebox(rewriteQuery(deps.verifier, history, input.question, { timeoutMs: budget }), budget, "retrieval");
        call = r.call;
        if (r.ok) { resolvedQuery = r.query; outcome = "ok"; } else outcome = r.failure;
      } catch { outcome = "timeout"; }
      llmCalls.push({ purpose: "rewrite", tier: null, model: call?.model ?? deps.verifier.model, prompt_tokens: call?.promptTokens ?? null,
        completion_tokens: call?.completionTokens ?? null, latency_ms: call?.latencyMs ?? now() - t0,
        // Both queries are stored: the raw question is the user message; the standalone query is kept here (it is never displayed).
        retrieval: { kind: "rewrite", outcome, history_messages: history.length, ...(resolvedQuery ? { resolved_query: resolvedQuery } : {}) } });
    }

    // --- embed + hybrid search (user-scoped client) + confidence gate + cross-reference expansion ---
    let embedMs = 0, embedCalled = false;
    const timedEmbedder: Embedder = {
      model: deps.embedder.model,
      embed: async (texts) => {
        embedCalled = true;
        const t0 = now();
        try { return await timebox(deps.embedder.embed(texts), Math.min(limits.embedTimeoutMs, remaining()), "embedding"); }
        catch (e) { throw e instanceof StageError ? e : new StageError("embedding", "failed"); }
        finally { embedMs = now() - t0; }
      },
    };
    // Property scope: the corpus's property names are needed BEFORE retrieval so ineligible sections never enter the context. Server-side only:
    // the client sends a property id, the server maps it to the corpus's own name and classifies every section from its stored headings.
    const scopedProperty = isScopedProperty(input.property) ? propertyById(input.property)! : null;
    let eligible: Eligibility | undefined, selectedProperty: string | null = null, preScope: Awaited<ReturnType<typeof getCorpusScope>> | null = null, ineligibleCount = 0;
    if (scopedProperty) {
      try { preScope = await timebox(getCorpusScope(deps.supabase), remaining(), "deadline"); }
      catch (e) { return e instanceof StageError ? fail(e.stage, e.code) : fail("retrieval", "corpus_read_failed"); }
      selectedProperty = normalizeText(scopedProperty.name);
      eligible = makeEligibility(scopedProperty.name, preScope.propertyScope);
      ineligibleCount = preScope.headings.filter((h) => !h.section_key.endsWith("#0") && !eligible!(h)).length;
    }
    let retrieval: RetrievalResult;
    try {
      retrieval = await timebox(retrieve({ supabase: deps.supabase, embedder: timedEmbedder, query: resolvedQuery ?? input.question, config: cfg, expand: true, eligible, ineligibleCount }),
        remaining(), "deadline");
    } catch (e) {
      if (embedCalled) llmCalls.push({ purpose: "embedding", tier: null, model: deps.embedder.model, prompt_tokens: null, completion_tokens: null, latency_ms: embedMs, retrieval: null });
      if (e instanceof StageError) return fail(e.stage, e.code);
      return fail("retrieval", "failed");
    }
    const meta = retrievalMeta(retrieval, scopedProperty?.id ?? null);
    llmCalls.push({ purpose: "embedding", tier: null, model: deps.embedder.model, prompt_tokens: null, completion_tokens: null,
      latency_ms: embedMs, retrieval: retrieval.lowConfidence ? meta : null });

    if (retrieval.lowConfidence) {
      return { kind: "answer", answer: lowConfidenceAnswer(input.question), context: new Map(), llmCalls, lowConfidence: true, dropped: [], verificationReasons: [] };
    }

    // --- name masks (D3) ---
    let nameMasks: string[], propertyScope: PropertyScope;
    try { ({ nameMasks, propertyScope } = preScope ?? await timebox(getCorpusScope(deps.supabase), remaining(), "deadline")); }
    catch (e) { return e instanceof StageError ? fail(e.stage, e.code) : fail("retrieval", "corpus_read_failed"); }

    // One tier: generate, stage 1, stage 2, with at most one regeneration (A6 step 8: per tier one answer call plus one regeneration,
    // one entailment call per answer attempt). Used for tier 1 (retrieved context) and tier 2 (full corpus) alike.
    const runTier = async (tier: 1 | 2, sections: ContextSection[], handleMap: Map<string, ContextSection>, tierMeta: Record<string, unknown>):
      Promise<{ ok: true; run: TierRun } | { ok: false; stage: ErrorStage; code: string }> => {

      // One answer attempt. Every failure is a typed result (never an exception), so a failed regeneration can be told apart from a
      // failed first attempt: the first is an error outcome, the second keeps the first attempt's verified result.
      const runAttempt = async (n: 1 | 2, feedback: string | null): Promise<AttemptResult> => {
        if (remaining() < MIN_ANSWER_BUDGET_MS) return { ok: false, stage: "deadline", code: "timeout" };
        const answerBudget = Math.min(limits.answerTimeoutMs, remaining());
        let gen: Awaited<ReturnType<typeof generateAnswer>>;
        try {
          // The model carries its own request timeout; this box also bounds a model that ignores it.
          gen = await timebox(generateAnswer(deps.model, { sections, question: input.question, resolvedQuery, feedback }, { timeoutMs: answerBudget }),
            answerBudget, "generation");
        } catch (e) { return { ok: false, stage: e instanceof StageError ? e.stage : "generation", code: e instanceof StageError ? e.code : "failed" }; }
        const answerRow: LlmCallLog = { purpose: "answer", tier, model: gen.call?.model ?? deps.model.model, prompt_tokens: gen.call?.promptTokens ?? null,
          completion_tokens: gen.call?.completionTokens ?? null, latency_ms: gen.call?.latencyMs ?? 0, retrieval: { ...tierMeta, attempt: n } };
        if (gen.call) llmCalls.push(answerRow);
        if (!gen.ok) return { ok: false, stage: "generation", code: gen.failure };

        // Stage 1 (deterministic)
        let s1: Stage1Result;
        try { s1 = verifyStage1({ output: gen.output, question: input.question, context: handleMap, nameMasks, propertyScope, selectedProperty }); }
        catch { return { ok: false, stage: "verification", code: "failed" }; }

        // Stage 2 (entailment). Skipped only when neither claims nor relationships survived stage 1 (nothing to judge).
        let verified: VerifyResult, failedClaims: FailedClaim[] = s1.failedClaims;
        if (s1.claims.length === 0 && s1.relationships.length === 0) {
          verified = finalizeAnswer(s1);
        } else {
          if (remaining() < MIN_ANSWER_BUDGET_MS) return { ok: false, stage: "deadline", code: "timeout" };
          const budget = Math.min(limits.entailmentTimeoutMs, remaining());
          const input2 = buildEntailmentInput(s1, handleMap);
          let res: Awaited<ReturnType<typeof callEntailment>>;
          try { res = await timebox(callEntailment(deps.verifier, input2, { timeoutMs: budget }), budget, "entailment"); }
          catch (e) { return { ok: false, stage: "entailment", code: e instanceof StageError ? e.code : "failed" }; }
          const logEntailment = (extra: Record<string, unknown>) => {
            if (!res.call) return;
            llmCalls.push({ purpose: "entailment", tier, model: res.call.model, prompt_tokens: res.call.promptTokens, completion_tokens: res.call.completionTokens,
              latency_ms: res.call.latencyMs, retrieval: { kind: "claim_entailment", attempt: n, claims_sent: input2.claims.length,
                relationships_sent: input2.relationships.length, ...extra } });
          };
          if (!res.ok) { logEntailment({ outcome: res.failure }); return { ok: false, stage: "entailment", code: res.failure }; }
          const v = validateEntailment({ claimIds: input2.claims.map((c) => c.id), relationshipIds: input2.relationships.map((_, i) => relationshipId(i)) }, res.output);
          if (!v.ok) { logEntailment({ outcome: v.error }); return { ok: false, stage: "entailment", code: v.error }; }
          const applied = applyEntailment(s1, v);
          // Verdicts, flags and counts are logged here; the free-text REASON goes only to the private table (see VerificationReasonRow).
          logEntailment({ outcome: "ok", missing_claims: v.missingClaims.length, missing_relationships: v.missingRelationships.length,
            claims_kept: applied.claims.length, relationships_kept: applied.relationships.length,
            judgements: applied.judgements.map((j) => ({ id: j.id, verdict: j.verdict, answers_ask: j.answers_ask, kept: j.kept, missing: j.missing })) });
          for (const j of applied.judgements) reasons.push({ tier, attempt: n, claim_id: j.id, verdict: j.verdict, answers_ask: j.answers_ask, kept: j.kept, missing: j.missing, reason: j.reason });
          verified = finalizeAnswer(s1, applied);
          failedClaims = [...s1.failedClaims, ...applied.failedClaims];
        }
        answerRow.retrieval = { ...tierMeta, attempt: n, drops: summarizeDrops(verified.dropped), ask_fallback: verified.askFallback, status: verified.answer.status };
        return { ok: true, attempt: { verified, stage1: s1, failedClaims, answerRow } };
      };

      const first = await runAttempt(1, null);
      if (!first.ok) return first;
      let final = first.attempt;
      const produced = (a: Attempt) => a.stage1.submitted.claims > 0 || a.stage1.submitted.relationships > 0;
      let anyProduced = produced(first.attempt);

      // --- regeneration (A8): once, only when a failed claim is an authority claim or contains a number, or an ask lost all its claims ---
      const conflicts = findConflictCandidates(first.attempt.verified.answer, handleMap, 4, propertyScope);
      const omissions = findOmissionCandidates(first.attempt.verified.answer, handleMap);
      // A scope rejection (claim, relationship source or not-covered quotation naming another property) uses the same single regeneration; the retry is verified by the same strict checks.
      const scopeRejected = !!selectedProperty && first.attempt.stage1.dropped.some((d) => d.failed.some((f) => f.startsWith("d6:other_property")));
      const trigger = regenerationTrigger(first.attempt.failedClaims, first.attempt.verified.answer, first.attempt.stage1.asksWithSubmittedClaims, conflicts, omissions, scopeRejected);
      if (trigger.regenerate) {
        let regeneration: Record<string, unknown>;
        if (remaining() < REGENERATION_MIN_REMAINING_MS) {
          regeneration = { triggered: true, reasons: trigger.reasons, outcome: "skipped_deadline" };
        } else {
          const lost = asksThatLostAllClaims(first.attempt.verified.answer, first.attempt.stage1.asksWithSubmittedClaims);
          const feedback = buildFeedback(relevantFailures(first.attempt.failedClaims, first.attempt.verified.answer), lost, [...conflictFeedback(conflicts), ...omissionFeedback(omissions), ...(scopeRejected && scopedProperty ? [scopeFeedback(scopedProperty.name)] : [])]);
          const second = await runAttempt(2, feedback);
          // A regeneration triggered ONLY by a probe (possible conflict / possible omission) must not make the answer worse. It replaces the first
          // attempt only when it settles at least as many asks AND does what the probe asked: reports more conflict/ambiguity relationships, or
          // quotes the neighbouring text the probe pointed at. Any other trigger keeps the A8 behaviour.
          const probeOnly = trigger.reasons.every((r) => r === "possible_conflict" || r === "possible_omission");
          const flagged = (a: Attempt) => a.verified.answer.relationships.filter((r) => r.type !== "complementary").length;
          const shown = (a: Attempt) => normalizeText([...a.verified.answer.claims.flatMap((c) => c.quote_fragments), ...a.verified.answer.relationships.flatMap((r) => r.sources.flatMap((s) => s.quote_fragments))].join(" "));
          const better = second.ok && settledAsks(second.attempt.verified.answer) >= settledAsks(first.attempt.verified.answer)
            && ((conflicts.length > 0 && flagged(second.attempt) > flagged(first.attempt))
              || (omissions.length > 0 && omissions.some((o) => shown(second.attempt).includes(normalizeText(o.text).replace(/[.!?]+$/, "")))));
          if (second.ok && (!probeOnly || better)) { final = second.attempt; anyProduced = anyProduced || produced(second.attempt); regeneration = { triggered: true, reasons: trigger.reasons, outcome: "replaced" }; }
          else if (second.ok) regeneration = { triggered: true, reasons: trigger.reasons, outcome: "kept_first" };
          else regeneration = { triggered: true, reasons: trigger.reasons, outcome: "failed", stage: second.stage, code: second.code };   // attempt 1 stands
        }
        first.attempt.answerRow.retrieval = { ...first.attempt.answerRow.retrieval, regeneration };
      }
      return { ok: true, run: { final, produced: anyProduced, firstAnswerRow: first.attempt.answerRow } };
    };

    const t1 = await runTier(1, retrieval.sections, retrieval.handleMap, meta);
    if (!t1.ok) return fail(t1.stage, t1.code);
    let chosen = t1.run.final;
    let chosenContext = retrieval.handleMap;

    // --- tier 2 (A6 step 7) ---
    const reason: Tier2Reason | null = tier2Trigger({ answer: chosen.verified.answer, produced: t1.run.produced, topCosine: retrieval.gate.topCosine, bandMaxSim: t2cfg.bandMaxSim });
    if (reason) {
      let tier2: Record<string, unknown> = { reason };
      if (remaining() < TIER2_MIN_REMAINING_MS) { tier2 = { ...tier2, outcome: "skipped_deadline" }; }
      else {
        let corpus: Awaited<ReturnType<typeof fetchCorpusContext>> | null = null;
        try { corpus = await timebox(fetchCorpusContext(deps.supabase, eligible), remaining(), "deadline"); }
        catch { tier2 = { ...tier2, outcome: "failed", stage: "retrieval", code: "corpus_read_failed" }; }
        if (corpus && corpus.tokens > t2cfg.maxTokens) { tier2 = { ...tier2, outcome: "skipped_over_budget", corpus_tokens: corpus.tokens }; corpus = null; }
        if (corpus) {
          const t2 = await runTier(2, corpus.sections, corpus.handleMap,
            { gate: meta.gate, results: [], tier2_reason: reason, corpus_sections: corpus.sections.length, corpus_tokens: corpus.tokens });
          if (!t2.ok) tier2 = { ...tier2, outcome: "failed", stage: t2.stage, code: t2.code };   // a failed tier 2 keeps tier 1's verified result
          else if (settledAsks(t2.run.final.verified.answer) > settledAsks(chosen.verified.answer)) {
            chosen = t2.run.final; chosenContext = corpus.handleMap; tier2 = { ...tier2, outcome: "replaced" };
          } else tier2 = { ...tier2, outcome: "kept_tier1" };
        }
      }
      // the trigger reason is logged on tier 1's answer rows; what happened next is in `tier2.outcome`
      for (const row of llmCalls) if (row.purpose === "answer" && row.tier === 1) row.retrieval = { ...row.retrieval, tier2_reason: reason, tier2 };
    }

    return { kind: "answer", answer: chosen.verified.answer, context: chosenContext, llmCalls, lowConfidence: false, dropped: chosen.verified.dropped, verificationReasons: reasons,
      scope: selectedProperty && propertyScope ? { propertyScope, selectedProperty } : null };
  } catch (e) {
    return e instanceof StageError ? fail(e.stage, e.code) : fail("retrieval", "unexpected");
  }
}

// Hard backstop for the whole pipeline: even if a dependency ignores its own timeout, the caller gets an error outcome
// at the deadline. (Dependencies still carry their own per-call timeouts.)
//
// The pipeline itself works to a slightly EARLIER internal deadline (DEADLINE_MARGIN of the total). Every timebox is capped by the time
// remaining, so without a margin a regeneration or tier 2 attempt that starts near its threshold ends at the same instant as the backstop,
// and the backstop can turn an already verified tier 1 result into a 504. With the margin an optional step times out first, the pipeline
// falls back to the verified result it holds, and the backstop only fires for a dependency that ignores every timeout.
export const DEADLINE_MARGIN = 0.02;
export async function runPipelineWithDeadline(input: PipelineInput, deps: PipelineDeps): Promise<PipelineOutcome> {
  const limits = { ...DEFAULT_LIMITS, ...deps.limits };
  let timer: ReturnType<typeof setTimeout>;
  const deadline = new Promise<PipelineOutcome>((resolve) => {
    timer = setTimeout(() => resolve({ kind: "error", stage: "deadline", code: "timeout", llmCalls: [] }), limits.deadlineMs);
  });
  const inner = { ...deps, limits: { ...deps.limits, deadlineMs: Math.floor(limits.deadlineMs * (1 - DEADLINE_MARGIN)) } };
  try { return await Promise.race([runPipeline(input, inner), deadline]); } finally { clearTimeout(timer!); }
}
