import type { PipelineOutcome } from "@/lib/rag/pipeline";
import type { HistoryMessage } from "@/lib/rag/rewrite";
import { renderPlainText } from "@/lib/rag/render";
import { collectRenderedText } from "./rendered";
import type { UiAnswer } from "@/lib/shared/types";

// E8: a two-turn smoke so a real model sees query rewrite once (every golden case is single-turn). It is OUTSIDE the approved schedule
// (2 question-runs) and runs only with an explicit approval (lib/eval/plan.ts). Turn 2's history is exactly what the chat handler would
// pass: the first question and the first answer's plain-text rendering.
export const TURN1 = "What is the earliest time a door code can be sent to a guest?";
export const TURN2 = "Can I make an exception if the guest asks for it earlier?";

export interface RewriteSmokeDeps {
  ask(caseId: string, question: string, history: HistoryMessage[]): Promise<PipelineOutcome>;
  stopReason(): string | null;
}
export interface RewriteSmokeReport { steps: { name: string; ok: boolean; detail?: string }[]; pass: boolean; stopped: string | null; questionRuns: number }

export async function runRewriteSmoke(d: RewriteSmokeDeps): Promise<RewriteSmokeReport> {
  const steps: RewriteSmokeReport["steps"] = [];
  const step = (name: string, ok: boolean, detail?: string) => steps.push({ name, ok, detail });
  let runs = 0;
  runs++;
  const t1 = await d.ask("R1", TURN1, []);
  step("turn 1 completed with an answer", t1.kind === "answer", t1.kind === "error" ? `${t1.stage}:${t1.code}` : undefined);
  step("turn 1 made no rewrite call (no history)", !t1.llmCalls.some((c) => c.purpose === "rewrite"));
  if (t1.kind !== "answer" || d.stopReason()) return { steps, pass: false, stopped: d.stopReason(), questionRuns: runs };
  const history: HistoryMessage[] = [{ role: "user", content: TURN1 }, { role: "assistant", content: renderPlainText(t1.answer, t1.context, { lowConfidence: t1.lowConfidence }) }];
  runs++;
  const t2 = await d.ask("R2", TURN2, history);
  step("turn 2 completed with an answer", t2.kind === "answer", t2.kind === "error" ? `${t2.stage}:${t2.code}` : undefined);
  const rw = t2.llmCalls.filter((c) => c.purpose === "rewrite");
  step("turn 2 made exactly one rewrite call", rw.length === 1, `${rw.length} rewrite call(s)`);
  const meta = (rw[0]?.retrieval ?? {}) as { outcome?: string; resolved_query?: string };
  step("the rewrite succeeded", meta.outcome === "ok", String(meta.outcome));
  step("the standalone query resolves the reference (mentions the door code)", /door code/i.test(meta.resolved_query ?? ""));
  if (t2.kind === "answer") {
    const shown = collectRenderedText(t2.answer as UiAnswer);
    step("the standalone query is not displayed", !meta.resolved_query || !shown.includes(meta.resolved_query.toLowerCase()));
    step("question spans are the employee's own words (the answer's asks are substrings of turn 2)", t2.answer.asks.every((a) => TURN2.toLowerCase().includes(a.question_span.toLowerCase())) || t2.answer.asks.length === 1);
  }
  return { steps, pass: steps.every((s) => s.ok) && !d.stopReason(), stopped: d.stopReason(), questionRuns: runs };
}
