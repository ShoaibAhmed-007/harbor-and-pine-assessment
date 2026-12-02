import type { VerifiedAnswer, VerifiedClaim } from "../schema";
import { normalizeText } from "../normalize";
import { contentStems, contentWords, stem } from "./text";

// SHADOW check 2b (not enforced): different actors named as authorized for the SAME action by different sections, while the answer
// does not already carry a contradiction or ambiguity relationship for that ask. The F1 smoke run labelled such a pair "complementary",
// which renders with no banner and no escalation. An enforced version would add a server-generated `ambiguity` relationship.
//
// "Same action" is anchored to the employee's own words: a stem that occurs in BOTH claim texts (actor words removed) AND in the ask's
// question span. That is a heuristic. It cannot see conflicts stated without a named actor, and it can over-fire when two actors
// legitimately share an action; the exclusivity cue (only / never / cannot ...) separates the stronger candidates from the weaker ones.
export interface ConflictClaimEvidence { claim_id: string; section_key: string; actor: string; text: string; quote_fragments: string[] }
export interface AuthorityConflictFinding {
  ask_id: string; question_span: string;
  a: ConflictClaimEvidence; b: ConflictClaimEvidence;
  shared_action_terms: string[];     // stems in both claim texts and in the question span
  exclusivity_cues: string[];        // words such as "only" or "never" in either claim or its quote
  model_relationship_types: string[];// what the model labelled for this ask (may be empty)
  proposed: "force_ambiguity" | "none";
  reason: string;
}

const CUES = ["only", "never", "cannot", "can't", "not allowed", "must not", "sole", "solely", "exclusively", "alone"];
const evidence = (c: VerifiedClaim): ConflictClaimEvidence => ({ claim_id: c.id, section_key: c.section_key, actor: c.actor ?? "", text: c.text, quote_fragments: [...c.quote_fragments] });
const actorStems = (actor: string) => contentStems(actor);
// Same actor: identical normalized names, or (for names with content words) one stem set contains the other. A name made only of short
// words, such as "VA", has no content-word stems, so it can only match an identical name. No alias matching ("VA" is not "Virtual Assistant").
const sameActor = (a: string, b: string) => {
  if (normalizeText(a) === normalizeText(b)) return true;
  const x = actorStems(a), y = actorStems(b), xs = [...x], ys = [...y];
  return xs.length > 0 && ys.length > 0 && (xs.every((s) => y.has(s)) || ys.every((s) => x.has(s)));   // equal, or one contains the other
};
const textStems = (c: VerifiedClaim) => { const a = actorStems(c.actor ?? ""); return new Set(contentWords(c.text).map(stem).filter((s) => !a.has(s))); };

export function checkAuthorityConflicts(answer: VerifiedAnswer): AuthorityConflictFinding[] {
  const out: AuthorityConflictFinding[] = [];
  for (const ask of answer.asks) {
    const auth = answer.claims.filter((c) => c.ask_id === ask.id && c.kind === "authority" && c.actor);
    const types = answer.relationships.filter((r) => r.ask_id === ask.id).map((r) => r.type);
    const bannered = types.some((t) => t === "contradiction" || t === "ambiguity");
    const span = contentStems(ask.question_span);
    for (let i = 0; i < auth.length; i++) for (let j = i + 1; j < auth.length; j++) {
      const A = auth[i], B = auth[j];
      if (A.section_key === B.section_key) continue;                          // same section: not a cross-section conflict
      if (sameActor(A.actor!, B.actor!)) continue;    // same actor named twice
      const shared = [...textStems(A)].filter((s) => textStems(B).has(s) && span.has(s));
      if (!shared.length) continue;
      const blob = normalizeText([A.text, B.text, ...A.quote_fragments, ...B.quote_fragments].join(" \n "));
      const cues = CUES.filter((c) => new RegExp(`\\b${c.replace(/'/g, "['’]")}\\b`).test(blob));
      const propose = !bannered && cues.length > 0;
      out.push({
        ask_id: ask.id, question_span: ask.question_span, a: evidence(A), b: evidence(B), shared_action_terms: shared, exclusivity_cues: cues,
        model_relationship_types: types, proposed: propose ? "force_ambiguity" : "none",
        reason: bannered ? "already carries a contradiction or ambiguity relationship" : cues.length ? "different actors, same action, exclusivity cue, no conflict relationship" : "different actors, same action, but no exclusivity cue (may be alternatives)",
      });
    }
  }
  return out;
}
