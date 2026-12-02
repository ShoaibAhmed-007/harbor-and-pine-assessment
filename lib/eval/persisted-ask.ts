import type { SupabaseClient } from "@supabase/supabase-js";
import { toClientAnswer } from "@/lib/chat/sanitize";
import { finishTurn, startTurn } from "@/lib/chat/persist";
import { buildCitations } from "@/lib/rag/citations";
import { runPipelineWithDeadline, type PipelineDeps, type PipelineOutcome } from "@/lib/rag/pipeline";
import { renderPlainText } from "@/lib/rag/render";
import { GENERIC_ERROR } from "@/lib/rag/strings";

// One question asked the way the chat API asks it: start_turn, the pipeline, then finish_turn with the citations. The lifecycle runs need
// this (not the bare pipeline) because a historical citation can only be opened later, with its 'updated since' or 'removed' tag, if the
// citation row exists: RLS lets a user read an inactive section only through a citation they own. Uses the real persistence functions.
export async function askPersisted(o: { admin: SupabaseClient; userId: string; question: string; deps: PipelineDeps }): Promise<{ outcome: PipelineOutcome; sessionId: string; messageId: string }> {
  const turn = await startTurn(o.admin, { userId: o.userId, sessionId: null, question: o.question });
  const outcome = await runPipelineWithDeadline({ question: o.question }, o.deps);
  const base = { user_id: o.userId, session_id: turn.sessionId, user_message_id: turn.userMessageId };
  const messageId = await finishTurn(o.admin, outcome.kind === "answer"
    ? { ...base, status: outcome.answer.status, content: renderPlainText(outcome.answer, outcome.context, { lowConfidence: outcome.lowConfidence, propertyScope: outcome.scope?.propertyScope, selectedProperty: outcome.scope?.selectedProperty }), answer: toClientAnswer(outcome.answer),
        citations: buildCitations(outcome.answer), llm_calls: outcome.llmCalls, verification_reasons: outcome.verificationReasons }
    : { ...base, status: "error", content: GENERIC_ERROR, answer: null, citations: [], llm_calls: outcome.llmCalls });
  return { outcome, sessionId: turn.sessionId, messageId };
}
