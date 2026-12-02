// A8 "Fixed strings": the only server-authored text shown to users. Client-safe (no server imports) so the UI and the
// server share ONE definition. lib/rag/strings.ts re-exports these; tests match their normalized forms.
export type StoredReason = "absent" | "sop_says_not_covered" | "excluded_resource" | "needs_unstated_step" | "unverified";

export const ABSTENTION_OPENING = "I could not find this in the Harbor & Pine SOPs.";

export const NOT_COVERED_SENTENCES: Record<StoredReason, string> = {
  absent: "Not stated in the SOPs:",
  sop_says_not_covered: "The SOP says this is not covered here:",
  excluded_resource: "The SOPs point to a resource that is not part of the SOP set:",
  needs_unstated_step: "The SOPs do not state this step:",
  unverified: "No verifiable SOP text was found for:",
};

export const ROLE_NOTICE = "I can't verify anyone's role. This is what the SOP requires:";
export const BANNERS = { contradiction: "Conflict between SOPs", ambiguity: "Ambiguous between SOPs" } as const;
export const GENERIC_ERROR = "Something went wrong. Please try again.";
export const rateLimitMessage = (n: number) => `Too many requests. Try again in ${n} seconds.`;
