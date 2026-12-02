import type { VerifiedAnswer } from "../schema";
import { contentWords, contentStems, isContent, stem, words } from "./text";

// SHADOW check 2a (not enforced; NOT the spec's D6): content words in a claim's text that have no counterpart in its own quote
// fragments or actor. The F1 smoke run showed the model adding scope that sits in a section heading or a neighbouring sentence
// ("... under the <X> procedure") and not in the quoted line; D1 to D5 cannot see that. This reports it for review.
//
// What it can see: added words. What it cannot: negation flips, dropped exceptions, scope added with words that DO occur in the quote,
// and nominalised paraphrase ("decides" -> "decision"), which it will flag (a known false-positive source).
export interface UnsupportedTermFinding {
  claim_id: string; ask_id: string; kind: string; section_key: string;
  text: string; actor: string | null; quote_fragments: string[];     // the evidence, exactly as verified
  novel_terms: string[];            // content words of the claim text whose stem occurs in neither the fragments nor the actor
  scope_phrases: string[];          // scope-introducing phrases of the claim text that contain a novel term
  proposed: "drop" | "review";      // what an ENFORCED check would do (initial, unmeasured thresholds)
  reason: string;
}

// A phrase that introduces a scope or condition, up to the next punctuation mark.
const SCOPE_LEAD = new Set(["under", "within", "during", "for", "in", "at", "when", "whenever", "if", "unless", "while", "per", "as", "according"]);
const NOVEL_DROP_AT = 3;   // this many unsupported terms, or any inside a scope phrase, would be a drop; fewer is a review

function scopePhrases(text: string): string[] {
  const out: string[] = [];
  for (const clause of text.toLowerCase().split(/[.;:,!?()]/)) {
    const ws = clause.match(/[a-z]+(?:-[a-z]+)*/g) ?? [];
    for (let i = 0; i < ws.length; i++) {
      if (SCOPE_LEAD.has(ws[i])) { out.push(ws.slice(i, i + 7).join(" ")); break; }   // the first scope lead per clause
    }
  }
  return out;
}

export function checkUnsupportedTerms(answer: VerifiedAnswer): UnsupportedTermFinding[] {
  const findings: UnsupportedTermFinding[] = [];
  for (const c of answer.claims) {
    if (c.kind === "template") continue;                       // template text is rendered from the source section, not from the claim
    const support = contentStems([...c.quote_fragments, c.actor ?? ""].join(" "));
    const novel = [...new Set(contentWords(c.text).filter((w) => !support.has(stem(w))))];
    if (!novel.length) continue;
    const novelStems = new Set(novel.map(stem));
    const inScope = scopePhrases(c.text).filter((p) => words(p).some((w) => isContent(w) && novelStems.has(stem(w))));
    const drop = inScope.length > 0 || novel.length >= NOVEL_DROP_AT;
    findings.push({
      claim_id: c.id, ask_id: c.ask_id, kind: c.kind, section_key: c.section_key, text: c.text, actor: c.actor,
      quote_fragments: [...c.quote_fragments], novel_terms: novel, scope_phrases: inScope,
      proposed: drop ? "drop" : "review",
      reason: inScope.length ? "unsupported term inside a scope phrase" : novel.length >= NOVEL_DROP_AT ? `${novel.length} unsupported terms` : `${novel.length} unsupported term(s)`,
    });
  }
  return findings;
}
