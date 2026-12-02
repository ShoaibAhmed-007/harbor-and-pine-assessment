import type { VerifiedAnswer } from "../schema";
import { checkAuthorityConflicts, type AuthorityConflictFinding } from "./authority-conflict";
import { checkUnsupportedTerms, type UnsupportedTermFinding } from "./unsupported-terms";

// Shadow verification (R1). Pure and read-only: it takes a VerifiedAnswer that the verifier has already produced and returns what
// each check WOULD do if enforced. It never modifies the answer or its status, nothing in verify.ts, status.ts or the renderer imports
// it, and each check can be switched on or deleted independently. Not wired into the request pipeline: nothing here is persisted
// or shown to users. Today it is used by scripts/model-smoke for review.
export interface ShadowOptions { unsupportedTerms?: boolean; authorityConflict?: boolean }   // both default to on
export interface ShadowReport {
  unsupported_terms: UnsupportedTermFinding[] | null;      // null: check disabled
  authority_conflicts: AuthorityConflictFinding[] | null;
}
export function runShadowChecks(answer: VerifiedAnswer, opts: ShadowOptions = {}): ShadowReport {
  return {
    unsupported_terms: opts.unsupportedTerms === false ? null : checkUnsupportedTerms(answer),
    authority_conflicts: opts.authorityConflict === false ? null : checkAuthorityConflicts(answer),
  };
}
export type { AuthorityConflictFinding, UnsupportedTermFinding };
