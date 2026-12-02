import type { SupabaseClient } from "@supabase/supabase-js";
import type { Embedder } from "@/lib/ingest/embed";
import type { ChatModel } from "@/lib/rag/generate";
import type { VerifierModel } from "@/lib/rag/verifier";
import { runPipelineWithDeadline, type PipelineLimits, type PipelineOutcome } from "@/lib/rag/pipeline";
import { buildCitations } from "@/lib/rag/citations";
import { renderPlainText } from "@/lib/rag/render";
import { toClientAnswer, toClientCitations } from "./sanitize";
import { GENERIC_ERROR, rateLimitMessage } from "@/lib/rag/strings";
import { apiError, apiJson, defaultLogger, errLabel, type Logger } from "@/lib/api/http";
import { isScopedProperty } from "@/lib/shared/properties";
import { buildRewriteHistory, type HistoryRow } from "./history";
import { ChatRequestSchema, MAX_BODY_BYTES, issuesOf } from "./schemas";
import { SessionNotFound, finishTurn, startTurn, type FinishPayload } from "./persist";
import { RateLimitUnavailable, checkChatRateLimit, type RateLimitConfig } from "./ratelimit";
import { hasPendingTurn } from "./sessions";
import { MAX_HISTORY_MESSAGES, type HistoryMessage } from "@/lib/rag/rewrite";

// POST /api/chat. Pure logic with injected dependencies: the route file wires the real ones (lib/chat/deps.ts).
// Order (A3): authenticate (getUser) -> validate -> rate limit -> ownership and duplicate-turn checks (user-scoped)
// -> start_turn (secret-key) -> pipeline -> finish_turn (secret-key) -> JSON. Nothing is returned before verification.
// The property an answer was generated under travels with the stored answer JSON (no schema change), so source cards never depend on the
// currently selected property. Only a property-scoped answer carries it.
function withScope<T extends object | null>(answer: T, property: string | undefined): T | (T & { property_scope: string }) {
  return answer && isScopedProperty(property) ? { ...answer, property_scope: property } : answer;
}

export class ConfigError extends Error {
  constructor(message: string) { super(message); this.name = "ConfigError"; }
}

export interface ChatDeps {
  authenticate(): Promise<{ user: { id: string }; supabase: SupabaseClient } | { error: Response }>;
  admin(): SupabaseClient;           // secret-key client; used only for rate limiting, start_turn and finish_turn
  embedder(): Embedder;
  model(): ChatModel;
  verifier(): VerifierModel;         // verifier-class model for entailment (A3, A8); a missing one is a 503 before anything is stored
  rateLimit: RateLimitConfig;
  limits?: Partial<PipelineLimits>;
  now?: () => number;
  log?: Logger;
}

const FAILURE_STATUS = { deadline: 504 } as const;

export async function handleChat(request: Request, deps: ChatDeps): Promise<Response> {
  const now = deps.now ?? Date.now;
  const log = deps.log ?? defaultLogger;
  const t0 = now();

  // 1. Authentication. The user id comes from here and nowhere else.
  const auth = await deps.authenticate();
  if ("error" in auth) return auth.error;
  const { user, supabase } = auth;

  // 2. Request validation: JSON only, bounded size, strict schema.
  if (!(request.headers.get("content-type") ?? "").toLowerCase().startsWith("application/json")) {
    return apiError(415, "unsupported_media_type", "Content-Type must be application/json.");
  }
  const declared = Number(request.headers.get("content-length") ?? 0);
  if (declared > MAX_BODY_BYTES) return apiError(413, "payload_too_large", "Request body is too large.");
  let raw: string;
  try { raw = await request.text(); } catch { return apiError(400, "invalid_request", "Could not read the request body."); }
  if (new TextEncoder().encode(raw).length > MAX_BODY_BYTES) return apiError(413, "payload_too_large", "Request body is too large.");
  let json: unknown;
  try { json = JSON.parse(raw); } catch { return apiError(400, "invalid_json", "Request body must be valid JSON."); }
  const parsed = ChatRequestSchema.safeParse(json);
  if (!parsed.success) return apiError(400, "invalid_request", "The request is not valid.", { issues: issuesOf(parsed.error) });
  const { question, session_id: sessionId = null, property } = parsed.data;

  // 3. Configuration is checked before anything is persisted: a misconfigured server must not leave orphan messages.
  let admin: SupabaseClient, embedder: Embedder, model: ChatModel, verifier: VerifierModel;
  try { admin = deps.admin(); embedder = deps.embedder(); model = deps.model(); verifier = deps.verifier(); }
  catch (e) {
    log("chat.config_error", { user_id: user.id, error: e instanceof ConfigError ? "config" : errLabel(e) });
    return apiError(503, "service_unavailable", "The service is not available right now. Please try again later.");
  }

  // 4. Rate limiting through the trusted client. Fails closed.
  try {
    const rl = await checkChatRateLimit(admin, user.id, deps.rateLimit);
    if (!rl.allowed) {
      return apiError(429, "rate_limited", rateLimitMessage(rl.retryAfter), { retry_after: rl.retryAfter }, { "Retry-After": String(rl.retryAfter) });
    }
  } catch (e) {
    log("chat.rate_limit_error", { user_id: user.id, error: e instanceof RateLimitUnavailable ? "unavailable" : errLabel(e) });
    return apiError(503, "service_unavailable", "The service is not available right now. Please try again later.");
  }

  // 5. Ownership (user-scoped, so RLS applies) and duplicate-turn protection. A foreign session looks like a missing one.
  if (sessionId) {
    try {
      const own = await supabase.from("chat_sessions").select("id").eq("id", sessionId).maybeSingle();
      if (own.error) throw new Error("session lookup failed");
      if (!own.data) return apiError(404, "session_not_found", "Conversation not found.");
      if (await hasPendingTurn(supabase, sessionId, now())) {
        return apiError(409, "turn_in_progress", "The previous question in this conversation is still being answered.");
      }
    } catch (e) {
      log("chat.precheck_error", { user_id: user.id, error: errLabel(e) });
      return apiError(500, "internal_error", GENERIC_ERROR);
    }
  }

  // 6. start_turn: creates the session or verifies ownership, persists the user message.
  let turn: { sessionId: string; userMessageId: string };
  try { turn = await startTurn(admin, { userId: user.id, sessionId, question }); }
  catch (e) {
    if (e instanceof SessionNotFound) return apiError(404, "session_not_found", "Conversation not found.");
    log("chat.start_turn_error", { user_id: user.id, error: errLabel(e) });
    return apiError(500, "internal_error", GENERIC_ERROR);
  }

  // 6b. Conversation history for the query rewrite (A6 step 1): the last 4 messages before this one, through the user-scoped client.
  // It is used only to resolve references; a failed read means no rewrite (the raw question is used).
  let history: HistoryMessage[] = [];
  if (sessionId) {
    try {
      const h = await supabase.from("messages").select("id, role, content, status, answer").eq("session_id", turn.sessionId)
        .order("created_at", { ascending: false }).limit(MAX_HISTORY_MESSAGES + 1);
      if (!h.error) {
        // Scoped request: assistant answers from another property, from All properties or from before scoping are not shown to the rewrite (lib/chat/history.ts).
        history = buildRewriteHistory((h.data ?? []) as HistoryRow[], { excludeId: turn.userMessageId, property, max: MAX_HISTORY_MESSAGES });
      }
    } catch { history = []; }
  }

  // 7. Pipeline. Any exception becomes an error outcome; it is never turned into a not_covered answer.
  let outcome: PipelineOutcome;
  try {
    outcome = await runPipelineWithDeadline({ question, history, ...(isScopedProperty(property) ? { property } : {}) }, { supabase, embedder, model, verifier, limits: deps.limits, now: deps.now });
  } catch (e) {
    log("chat.pipeline_exception", { user_id: user.id, session_id: turn.sessionId, error: errLabel(e) });
    outcome = { kind: "error", stage: "verification", code: "exception", llmCalls: [] };
  }

  // 8. finish_turn: assistant message, citations and llm_calls in one transaction.
  const base = { user_id: user.id, session_id: turn.sessionId, user_message_id: turn.userMessageId };
  let payload: FinishPayload;
  if (outcome.kind === "answer") {
    // messages.answer is returned to clients, so it is stored in the client-safe shape (no per-claim verification, so no verifier
    // reason). The full verification record, reasons included, goes only to citations.verification and llm_calls (A8).
    payload = { ...base, status: outcome.answer.status, content: renderPlainText(outcome.answer, outcome.context, { lowConfidence: outcome.lowConfidence, propertyScope: outcome.scope?.propertyScope, selectedProperty: outcome.scope?.selectedProperty }),
      answer: withScope(toClientAnswer(outcome.answer), property), citations: buildCitations(outcome.answer), llm_calls: outcome.llmCalls,
      verification_reasons: outcome.verificationReasons };
  } else {
    payload = { ...base, status: "error", content: GENERIC_ERROR, answer: null, citations: [], llm_calls: outcome.llmCalls };
  }
  let assistantMessageId: string;
  try { assistantMessageId = await finishTurn(admin, payload); }
  catch (e) {
    // Not retried: a failure after commit is indistinguishable from one before it, and a blind retry could duplicate the
    // assistant message. The user message stays; the duplicate-turn window expires after maxDuration.
    log("chat.finish_turn_error", { user_id: user.id, session_id: turn.sessionId, error: errLabel(e) });
    return apiError(500, "internal_error", GENERIC_ERROR, { session_id: turn.sessionId, user_message_id: turn.userMessageId });
  }

  log("chat.turn", { user_id: user.id, session_id: turn.sessionId, status: payload.status, latency_ms: now() - t0,
    stage: outcome.kind === "error" ? outcome.stage : null, code: outcome.kind === "error" ? outcome.code : null,
    low_confidence: outcome.kind === "answer" ? outcome.lowConfidence : null });

  if (outcome.kind === "error") {
    const status = outcome.stage === "deadline" || outcome.code === "timeout" ? FAILURE_STATUS.deadline : 502;
    return apiError(status, status === 504 ? "timeout" : "upstream_error", GENERIC_ERROR,
      { session_id: turn.sessionId, user_message_id: turn.userMessageId, assistant_message_id: assistantMessageId });
  }
  return apiJson({
    session_id: turn.sessionId, user_message_id: turn.userMessageId,
    message: { id: assistantMessageId, role: "assistant", status: payload.status, content: payload.content,
      answer: payload.answer, citations: toClientCitations(payload.citations) },
  });
}
