import type { AnswerStatus, VerifiedAsk, VerifiedClaim, VerifiedNotCovered, VerifiedRelationship } from "./schema";

// A7 status, computed server-side after verification. Dropped claims never change the status directly; they matter
// only when they leave an ask uncovered.
export interface StatusInput {
  asks: VerifiedAsk[]; claims: VerifiedClaim[]; relationships: VerifiedRelationship[]; notCovered: VerifiedNotCovered[];
  // Ask ids for which the model SUBMITTED at least one claim (before verification). Only these can lose their claims.
  asksWithSubmittedClaims: ReadonlySet<string>;
}
export interface StatusResult {
  status: AnswerStatus; claims: VerifiedClaim[]; notCovered: VerifiedNotCovered[]; superseded: string[];
}

// Reasons whose verified quote is an SOP sentence of absence; claims under such an ask are dropped.
const ABSENCE_REASONS = new Set(["sop_says_not_covered", "excluded_resource"]);

export function computeStatus(input: StatusInput): StatusResult {
  const { asks, relationships } = input;
  const notCovered = [...input.notCovered];

  // Claims under an ask with a verified statement of absence are dropped (superseded_by_absence).
  const absentAsks = new Set(notCovered.filter((n) => ABSENCE_REASONS.has(n.reason)).map((n) => n.ask_id));
  const superseded = input.claims.filter((c) => absentAsks.has(c.ask_id)).map((c) => c.id);
  const claims = input.claims.filter((c) => !absentAsks.has(c.ask_id));

  const covered = (askId: string) => claims.some((c) => c.ask_id === askId) || relationships.some((r) => r.ask_id === askId);

  // A7: an ask that submitted claims, lost all of them to verification and has no other not_covered item gets the
  // server-generated `unverified` item. An ask for which the model submitted no claims is NOT given one: it is simply
  // not covered, and follows the normal missing-information logic (a gap, no invented item).
  for (const a of asks) {
    if (input.asksWithSubmittedClaims.has(a.id) && !covered(a.id) && !notCovered.some((n) => n.ask_id === a.id)) {
      notCovered.push({ ask_id: a.id, reason: "unverified", handle: null, section_id: null, section_key: null, quote_fragments: null });
    }
  }

  const hasGap = (askId: string) => notCovered.some((n) => n.ask_id === askId) || !covered(askId);
  const anyCovered = asks.some((a) => covered(a.id));
  const allCovered = asks.every((a) => covered(a.id));
  const status: AnswerStatus = !anyCovered ? "not_covered" : allCovered && !asks.some((a) => hasGap(a.id)) ? "answered" : "partial";
  return { status, claims, notCovered, superseded };
}
