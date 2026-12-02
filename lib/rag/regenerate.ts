import { extractQuantities } from "./numbers";
import { normalizeText } from "./normalize";
import type { FailedClaim } from "./verify";
import type { VerifiedAnswer } from "./schema";

// A8 failure policy: regenerate once, with a feedback block listing failed claim ids and reasons, if a failed claim is an authority
// claim or contains a number, or if any ask lost all its claims; skip regeneration when fewer than 30 s of the deadline remain.
// After regeneration, drop whatever still fails; no further retries (decisions recorded in DECISIONS.md).

export const REGENERATION_MIN_REMAINING_MS = 30_000;   // A8, A10

const ABSENCE_REASONS = new Set(["sop_says_not_covered", "excluded_resource"]);

// asksWithSubmittedClaims: ask ids for which the model submitted at least one claim. An ask "lost all its claims" when it submitted
// some and none survived. An ask under a verified statement of absence is not counted: the server drops its claims on purpose.
export function asksThatLostAllClaims(answer: VerifiedAnswer, asksWithSubmittedClaims: ReadonlySet<string>): string[] {
  const absent = new Set(answer.not_covered.filter((n) => ABSENCE_REASONS.has(n.reason)).map((n) => n.ask_id));
  // an ask answered by a reported conflict is not "lost": its claims are shown inside the conflict (restating claims are superseded)
  return answer.asks.map((a) => a.id).filter((id) => asksWithSubmittedClaims.has(id) && !absent.has(id) && !answer.claims.some((c) => c.ask_id === id)
    && !answer.relationships.some((r) => r.ask_id === id));
}

export const containsNumber = (text: string) => extractQuantities(normalizeText(text)).length > 0;

// Claims under an ask that has a verified statement of absence are dropped by the server on purpose (superseded_by_absence), so a
// failure of one of them is no reason to regenerate and no feedback.
export function relevantFailures(failed: FailedClaim[], answer: VerifiedAnswer): FailedClaim[] {
  const absent = new Set(answer.not_covered.filter((n) => ABSENCE_REASONS.has(n.reason)).map((n) => n.ask_id));
  return failed.filter((f) => !absent.has(f.ask_id));
}

// `failed` holds every submitted claim that failed stage 1 or stage 2.
export function regenerationTrigger(allFailed: FailedClaim[], answer: VerifiedAnswer, asksWithSubmittedClaims: ReadonlySet<string>, conflicts: readonly unknown[] = [], omissions: readonly unknown[] = [], scopeRejected = false):
  { regenerate: boolean; reasons: string[] } {
  const failed = relevantFailures(allFailed, answer);
  const reasons: string[] = [];
  if (failed.some((f) => f.kind === "authority")) reasons.push("authority_claim_failed");
  if (failed.some((f) => containsNumber(f.text))) reasons.push("claim_with_number_failed");
  if (asksThatLostAllClaims(answer, asksWithSubmittedClaims).length) reasons.push("ask_lost_all_claims");
  if (scopeRejected) reasons.push("other_property_reference");   // a claim, relationship source or not-covered quotation was rejected for naming another property
  if (omissions.length) reasons.push("possible_omission");   // lib/rag/completeness.ts: a quoted line/table row has a neighbour the ask may need
  if (conflicts.length) reasons.push("possible_conflict");   // lib/rag/conflicts.ts: another retrieved section names a different actor for the same decision
  return { regenerate: reasons.length > 0, reasons };
}

// Data-only feedback line for a scope rejection (the block goes to the answering model as data, like every other feedback line).
export const scopeFeedback = (propertyName: string) =>
  `property scope: this answer is for ${propertyName} only. Remove every reference to any other property (names, values, exceptions, parentheticals) from claim text and quotations; quote only the source span that applies to ${propertyName} or to all properties.`;

const MAX_LINE = 240;
// Failed claim ids and reasons. Reasons are check codes, or the verifier's internal reason for a stage 2 failure; the block goes to the
// answering model only (as data) and is never shown to anyone.
export function buildFeedback(failed: FailedClaim[], lostAsks: string[], extraLines: string[] = []): string {
  const lines = failed.map((f) => `claim ${f.id}: ${f.codes.join(", ")}${f.reason ? ` - ${f.reason}` : ""}`.replace(/\s+/g, " ").slice(0, MAX_LINE));
  if (lostAsks.length) lines.push(`asks left without any verified claim: ${lostAsks.join(", ")}`);
  return [...lines, ...extraLines].join("\n");
}
