import type { SupabaseClient } from "@supabase/supabase-js";
import type { CitationRow } from "@/lib/rag/citations";

// Chat writes go only through start_turn and finish_turn (A4/A10), called with the secret-key client. The user id comes
// from requireUser, never from the request body. Both functions verify session ownership themselves, because
// INVOKER functions run as service_role bypass RLS.
export class SessionNotFound extends Error {
  constructor() { super("session not found"); this.name = "SessionNotFound"; }
}
export class PersistenceError extends Error {
  constructor(public readonly op: "start_turn" | "finish_turn") { super(`${op} failed`); this.name = "PersistenceError"; }
}

export async function startTurn(admin: SupabaseClient, p: { userId: string; sessionId: string | null; question: string }):
  Promise<{ sessionId: string; userMessageId: string }> {
  const { data, error } = await admin.rpc("start_turn", { p_user_id: p.userId, p_session_id: p.sessionId, p_question: p.question });
  if (error) {
    if (error.code === "P0002") throw new SessionNotFound();
    throw new PersistenceError("start_turn");
  }
  const row = Array.isArray(data) ? data[0] : data;
  if (!row?.session_id || !row?.message_id) throw new PersistenceError("start_turn");
  return { sessionId: row.session_id as string, userMessageId: row.message_id as string };
}

export interface LlmCallRow {
  purpose: "embedding" | "answer" | "entailment" | "rewrite"; tier: number | null; model: string; prompt_tokens: number | null;
  completion_tokens: number | null; latency_ms: number; retrieval: Record<string, unknown> | null;
}
export interface FinishPayload {
  user_id: string; session_id: string; user_message_id: string;
  status: "answered" | "partial" | "not_covered" | "error";
  content: string; answer: unknown | null; citations: CitationRow[]; llm_calls: LlmCallRow[];
  // Free-text verifier reasons: inserted by finish_turn into the private, server-only verification_reasons table.
  verification_reasons?: VerificationReasonPayload[];
}
export interface VerificationReasonPayload {
  tier: 1 | 2; attempt: 1 | 2; claim_id: string; verdict: "supported" | "partial" | "unsupported"; answers_ask: boolean; kept: boolean; missing: boolean; reason: string;
}

// One transaction: assistant message, citations and llm_calls commit together or not at all.
export async function finishTurn(admin: SupabaseClient, payload: FinishPayload): Promise<string> {
  const { data, error } = await admin.rpc("finish_turn", { payload });
  if (error) {
    if (error.code === "P0002") throw new SessionNotFound();
    throw new PersistenceError("finish_turn");
  }
  if (typeof data !== "string") throw new PersistenceError("finish_turn");
  return data;
}
