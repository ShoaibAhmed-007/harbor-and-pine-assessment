import { callEntailment, VERIFIER_EFFORTS, type VerifierModel } from "@/lib/rag/verifier";
import type { EntailmentInput } from "@/lib/rag/entailment";

// E6 (PREPARED, NOT EXECUTED): a small, capped smoke of a candidate verifier model. It finds, among the known effort names, the LOWEST one
// the provider ACCEPTS, and confirms that temperature 0 and strict structured output are accepted. It does not choose a model and the
// repository claims nothing from it until it has been run under a separate approval. "Lowest accepted" is about the probed list only:
// it is not proof that the model has no lower setting.
//   call 1: no reasoning_effort, temperature 0, strict schema  -> if the provider rejects this, the model cannot be the verifier;
//   then the efforts, lowest first, one call each, stopping at the first accepted value.
// Every call is counted against `maxCalls`; the next call is never made once the cap is reached.
export const PROBE_INPUT: EntailmentInput = {
  claims: [
    { id: "c1", kind: "fact", actor: null, text: "Vehicles may not park on the street after 10 PM.", question_span: "when can I park", quote_fragments: ["No street parking after 10 PM"], heading_path: "3. Parking rules", owner: "Operations Manager" },
    { id: "c2", kind: "fact", actor: null, text: "Guests may keep a pet snake.", question_span: "can a guest keep a snake", quote_fragments: ["No street parking after 10 PM"], heading_path: "3. Parking rules", owner: "Operations Manager" },
  ],
  relationships: [],
};   // invented text on purpose: a smoke must not depend on SOP content

export interface SmokeStep { label: string; effort: string | null; outcome: "accepted" | "rejected" | "failed"; detail: string; verdicts?: Record<string, string>; promptTokens: number | null; completionTokens: number | null }
export interface VerifierSmokeReport {
  model: string; label: string; calls: number; maxCalls: number; steps: SmokeStep[];
  baseline: "ok" | "rejected" | "failed" | "not run"; lowestAccepted: string | null; blocker: string | null;
}

const statusOf = (detail: string) => Number(/status (\d{3})/.exec(detail)?.[1] ?? 0);

export async function runVerifierSmoke(o: { model: string; label: string; makeModel(effort: string | null): VerifierModel; maxCalls: number; efforts?: readonly string[] }): Promise<VerifierSmokeReport> {
  const efforts = o.efforts ?? VERIFIER_EFFORTS;
  const rep: VerifierSmokeReport = { model: o.model, label: o.label, calls: 0, maxCalls: o.maxCalls, steps: [], baseline: "not run", lowestAccepted: null, blocker: null };
  const probe = async (label: string, effort: string | null): Promise<SmokeStep | null> => {
    if (rep.calls >= o.maxCalls) { rep.blocker = `stopped at the call cap (${o.maxCalls})`; return null; }
    rep.calls++;
    const r = await callEntailment(o.makeModel(effort), PROBE_INPUT, { timeoutMs: 30_000 });
    let step: SmokeStep;
    if (r.ok) step = { label, effort, outcome: "accepted", detail: "valid strict output", verdicts: Object.fromEntries(r.output.claims.map((c) => [c.id, c.verdict])), promptTokens: r.call.promptTokens, completionTokens: r.call.completionTokens };
    else if (r.failure === "transport" && statusOf(r.detail) === 400) step = { label, effort, outcome: "rejected", detail: "HTTP 400 (the provider rejected the request)", promptTokens: null, completionTokens: null };
    else step = { label, effort, outcome: "failed", detail: `${r.failure}: ${r.detail.slice(0, 120)}`, promptTokens: r.call?.promptTokens ?? null, completionTokens: r.call?.completionTokens ?? null };
    rep.steps.push(step);
    return step;
  };
  const base = await probe("baseline (temperature 0, strict schema, no effort)", null);
  if (!base) return rep;
  rep.baseline = base.outcome === "accepted" ? "ok" : base.outcome === "rejected" ? "rejected" : "failed";
  if (base.outcome !== "accepted") { rep.blocker = base.outcome === "rejected" ? "the provider rejects temperature 0 or the strict schema without any effort: the model cannot be the verifier (temperature 0 is mandatory)" : "the baseline call failed for a reason other than HTTP 400; no conclusion"; return rep; }
  for (const e of efforts) {
    const s = await probe(`effort ${e}`, e);
    if (!s) return rep;
    if (s.outcome === "accepted") { rep.lowestAccepted = e; return rep; }
    if (s.outcome === "failed") { rep.blocker = `the probe of effort ${e} failed for a reason other than HTTP 400; no conclusion beyond this point`; return rep; }
  }
  return rep;
}

export function renderVerifierSmoke(r: VerifierSmokeReport): string {
  return ["# Verifier model smoke", "", `**${r.label}**`, "", `- Model: ${r.model}`, `- Calls: ${r.calls} of at most ${r.maxCalls}`,
    `- Baseline (temperature 0, strict output): ${r.baseline}`,
    `- Lowest effort ACCEPTED among [${VERIFIER_EFFORTS.join(", ")}]: ${r.lowestAccepted ?? "none found"}`, r.blocker ? `- Blocker: ${r.blocker}` : "",
    "", "This reports what the provider accepted for one invented probe. It is not proof that the model has no lower setting, and says nothing about verification quality beyond the two probe verdicts.", "",
    "| Call | Effort | Outcome | Detail | Verdicts | Tokens in / out |", "| --- | --- | --- | --- | --- | --- |",
    ...r.steps.map((s) => `| ${s.label} | ${s.effort ?? "-"} | ${s.outcome} | ${s.detail} | ${s.verdicts ? JSON.stringify(s.verdicts) : ""} | ${s.promptTokens ?? "-"} / ${s.completionTokens ?? "-"} |`), ""].filter((x) => x !== undefined).join("\n");
}
