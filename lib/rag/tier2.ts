import type { VerifiedAnswer } from "./schema";

// A6 step 7: controlled tier 2. Pure decision logic; the pipeline supplies the numbers and runs the tier.
//
// Tier 2 runs only when at least 35 s of the deadline remain (TIER2_MIN_REMAINING_MS) and one of these holds:
//   (a) total verification failure: tier 1 produced claims or relationships and, after regeneration, nothing verified at all;
//   (b) suspected retrieval miss: at least one ask ended uncovered with reason `absent` (no SOP statement cited for it), the
//       confidence gate did not fire (the pipeline only gets here when it did not), and top cosine < TIER2_BAND_MAX_SIM.
// It never runs: for low confidence; for asks the model covered with a cited statement of absence (sop_says_not_covered,
// excluded_resource); or when tier 1 has at least one covered ask and no total failure.
//
// Reading recorded in DECISIONS.md: v1.1 says tier 2 never runs "when tier 1 has at least one covered ask and no total failure", so
// condition (b) is only reachable when NO ask is covered by a claim or relationship; a partially answered question does not trigger it.

export type Tier2Reason = "total_verification_failure" | "suspected_retrieval_miss";
const ABSENCE = new Set(["sop_says_not_covered", "excluded_resource"]);

export const coveredAsks = (a: VerifiedAnswer): Set<string> =>
  new Set(a.asks.map((k) => k.id).filter((id) => a.claims.some((c) => c.ask_id === id) || a.relationships.some((r) => r.ask_id === id)));
export const absenceCitedAsks = (a: VerifiedAnswer): Set<string> =>
  new Set(a.not_covered.filter((n) => ABSENCE.has(n.reason)).map((n) => n.ask_id));

export function tier2Trigger(p: { answer: VerifiedAnswer; produced: boolean; topCosine: number | null; bandMaxSim: number }): Tier2Reason | null {
  const covered = coveredAsks(p.answer), absence = absenceCitedAsks(p.answer);
  if (p.produced && covered.size === 0 && absence.size === 0) return "total_verification_failure";
  if (covered.size > 0) return null;
  const candidates = p.answer.asks.filter((a) => !absence.has(a.id) && p.answer.not_covered.some((n) => n.ask_id === a.id && n.reason === "absent"));
  if (candidates.length && p.topCosine !== null && p.topCosine < p.bandMaxSim) return "suspected_retrieval_miss";
  return null;
}

// How much an answer settles: asks covered by a verified claim or relationship, plus asks settled by a cited statement of absence.
// Tier 2 replaces tier 1 only when it settles strictly more asks (v1.1 does not say how the two results combine; DECISIONS.md).
export function settledAsks(a: VerifiedAnswer): number {
  return new Set([...coveredAsks(a), ...absenceCitedAsks(a)]).size;
}
