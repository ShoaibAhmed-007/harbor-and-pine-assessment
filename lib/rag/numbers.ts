import { normalizeText } from "./normalize";

// A8 D3: every quantity in the claim text must appear among the quantities of its quote fragments.
// Before extraction, name phrases and section identifiers are masked so that "Bellview Tower 1207" or
// "SOP 05 section 6" do not count as claimed quantities.

const NUMBER_WORDS = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven",
  "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen", "twenty"];
const WORD_TO_DIGIT = new Map(NUMBER_WORDS.map((w, i) => [w, String(i)]));
const QUANTITY_RE = new RegExp(`\\d+(?:[.,]\\d+)*|\\b(?:${NUMBER_WORDS.join("|")})\\b`, "g");
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const bounded = (phrase: string) => new RegExp(`(?<![a-z0-9])${escape(phrase).replace(/\s+/g, "\\s+")}(?![a-z0-9])`, "g");

// (a) Name phrases: one to three capitalized words followed by a number token, present in at least two active
// sections (matched on embed_text, i.e. heading path plus content). "SOP NN" is excluded here because (b) covers it, as does "Section N".
// On the current corpus this yields exactly: Bellview Tower 1207, Bellview 1207, Unit 4B, Unit 1207.
export function buildNameMasks(sections: { section_key: string; embed_text: string }[]): string[] {
  const re = /\b([A-Z][A-Za-z'’-]*(?:\s+[A-Z][A-Za-z'’-]*){0,2})\s+(\d[A-Za-z0-9]*)\b/g;
  const seen = new Map<string, Set<string>>();
  for (const s of sections) {
    for (const m of s.embed_text.matchAll(re)) {
      // 'SOP NN' and 'section N' are identifiers handled by rule (b); a sentence-start word before them ('See SOP 05')
      // must not turn them into a corpus-wide mask that skips the cited-section check.
      if (/\b(SOP|Section)\b/i.test(m[1])) continue;
      const phrase = `${m[1]} ${m[2]}`;
      (seen.get(phrase) ?? seen.set(phrase, new Set()).get(phrase)!).add(s.section_key);
    }
  }
  return [...seen].filter(([, keys]) => keys.size >= 2).map(([p]) => normalizeText(p))
    .sort((a, b) => b.length - a.length || a.localeCompare(b));
}

// Mask name phrases everywhere; mask 'SOP NN' and 'section N[.N]' only when the same phrase occurs in the cited section.
export function maskIdentifiers(normalized: string, nameMasks: string[], citedSectionNormalized: string): string {
  let s = normalized;
  for (const m of nameMasks) s = s.replace(bounded(m), " ");
  for (const re of [/\bsop\s+\d{1,3}\b/g, /\bsection\s+\d+(?:\.\d+)?\b/g]) {
    s = s.replace(re, (phrase) => (bounded(phrase.replace(/\s+/g, " ")).test(citedSectionNormalized) ? " " : phrase));
  }
  return s;
}

// Quantities: digit groups (thousands commas removed; '12:00' gives 12 and 00; '00' is ignored) plus number words
// zero to twenty mapped to digits. Leading zeros are kept ("08" and "8" differ), so a claim cannot loosen a quote.
export function extractQuantities(normalized: string): string[] {
  const out: string[] = [];
  for (const m of normalized.matchAll(QUANTITY_RE)) {
    const tok = m[0];
    const word = WORD_TO_DIGIT.get(tok);
    if (word !== undefined) { out.push(word); continue; }
    const parts = /^\d{1,3}(,\d{3})+(\.\d+)?$/.test(tok) ? [tok.replace(/,/g, "")] : tok.split(",");
    for (const p of parts) if (!/^0{2,}$/.test(p)) out.push(p);
  }
  return out;
}

export interface NumericCheck { ok: boolean; unsupported: string[] }

// extraMasks: additional normalized phrases to mask in both claim and quote. The caller passes a template id ("d1") only
// for a template claim whose id D5 has already verified against the cited section's template_ids, because the claim's
// naming of its own template ("Use template D1") is an identifier, not a quantity.
export function verifyQuantities(claimText: string, fragments: string[], nameMasks: string[], citedContentMd: string,
  extraMasks: string[] = []): NumericCheck {
  const masks = extraMasks.length ? [...nameMasks, ...extraMasks] : nameMasks;
  const cited = normalizeText(citedContentMd);
  const claimQ = extractQuantities(maskIdentifiers(normalizeText(claimText), masks, cited));
  const quoteQ = new Set(extractQuantities(maskIdentifiers(fragments.map(normalizeText).join(" "), masks, cited)));
  const unsupported = [...new Set(claimQ.filter((q) => !quoteQ.has(q)))];
  return { ok: unsupported.length === 0, unsupported };
}
