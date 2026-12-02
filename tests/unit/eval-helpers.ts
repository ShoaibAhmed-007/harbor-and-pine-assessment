import { readFileSync } from "node:fs";
import path from "node:path";
import type { GoldenCase } from "@/lib/rag/retrieval-metrics";
import type { UiAnswer, UiClaim } from "@/lib/shared/types";
import type { CaseOutcome } from "@/lib/eval/types";
import { assistantMessage } from "../ui/helpers";
import { ask, claim, emptyOutput } from "./rag-fixtures";

// Scripted material for the evaluation-harness tests. Everything here is TEST OUTPUT, not an evaluation result. Where an answer
// is built through the real verifier it uses REAL SOP text, so the deterministic checks run on realistic structures.
export const golden = JSON.parse(readFileSync(path.resolve(__dirname, "../../eval/golden.json"), "utf8")) as GoldenCase[];
export const g = (id: string) => golden.find((c) => c.id === id)!;
const out = (o: Partial<ReturnType<typeof emptyOutput>>) => ({ ...emptyOutput(), ...o });
const EV = ["Problem | What to do", "| Guest asks about EV charging | Not covered by this SOP – check with the Operations Manager before answering. |"];

export const realAnswers: Record<string, () => UiAnswer> = {
  G01: () => assistantMessage(out({ asks: [ask("a1", "earliest time a door code can be sent")], claims: [claim({ id: "c1", handle: "S1",
    text: "Door codes are never sent earlier than 12:00 PM on the arrival day.", quote_fragments: ["Never send door codes earlier than 12:00 PM on the arrival day"] })] }), g("G01").question, ["SOP01#3"]).answer!,
  G19: () => assistantMessage(out({ asks: [ask("a1", "EV charging")], not_covered: [{ ask_id: "a1", reason: "sop_says_not_covered", handle: "S1", quote_fragments: EV }] }), g("G19").question, ["SOP03#4"]).answer!,
  G20: () => assistantMessage(out({ asks: [ask("a1", "nightly rate for The Harbor Loft")], not_covered: [{ ask_id: "a1", reason: "absent", handle: null, quote_fragments: null }] }), g("G20").question, ["SOP01#3"]).answer!,
  G14: () => assistantMessage(out({ asks: [ask("a1", "allowed to cancel a guest's booking")], relationships: [{ ask_id: "a1", type: "contradiction", sources: [
    { handle: "S1", quote_fragments: ["the Guest Experience Lead decides whether to cancel the booking. The VA never cancels on their own."] },
    { handle: "S2", quote_fragments: ["send the booking to the Operations Manager, who may cancel it (only the Operations Manager can cancel)"] }] }] }), g("G14").question, ["SOP05#3", "SOP07#3"]).answer!,
};

// A crafted answer for rule matrices (not built through the verifier).
export function ui(over: Omit<Partial<UiAnswer>, "claims"> & { claims?: Partial<UiClaim>[] } = {}): UiAnswer {
  const claims: UiClaim[] = (over.claims ?? []).map((c, i) => ({ id: `c${i + 1}`, ask_id: "a1", kind: "fact", text: "", handle: "S1", section_id: "id", section_key: "SOP01#3", quote_fragments: [], actor: null, template_id: null, ...c }));
  return { asks: [{ id: "a1", question_span: "the question" }], asker_role_claim: false, relationships: [], not_covered: [], status: "answered", ...over, claims };
}
export const rel = (type: "contradiction" | "ambiguity" | "complementary", keys: string[]) => ({ ask_id: "a1", type, owners: [], recommendation: type === "complementary" ? null : "Recommended: escalate to the SOP owners before acting.",
  sources: keys.map((k, i) => ({ handle: `S${i + 1}`, section_id: `id-${k}`, section_key: k, quote_fragments: ["x"] })) });

export function outcome(answer: UiAnswer | null, over: Partial<CaseOutcome> = {}): CaseOutcome {
  return { kind: answer ? "answer" : "error", answer, errorCode: answer ? null : "generation:transport", retrievedKeys: [], topCosine: 0.5, maxLexCov: 0.7, gateFired: false,
    keptClaims: answer?.claims.length ?? 0, droppedClaims: 0, claimsAllVerified: answer ? true : null, latencyMs: 100, promptTokens: 10, completionTokens: 5, tier2Reason: null, ...over };
}
