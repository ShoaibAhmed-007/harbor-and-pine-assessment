import { normalizeText } from "../normalize";

// Shared, deliberately simple lexical helpers for the SHADOW checks (lib/rag/shadow). English only, no dictionary, no model.
// Shadow means: these functions read a verified answer and report what an enforced check WOULD do. They never change it.

export const STOPWORDS = new Set((
  "about above after again against also although always another because been before being below between both cannot could does doing done down " +
  "during each either else even ever every from further have having here however into just like made make many might more most much must " +
  "never only onto other otherwise over same should since some such than that their them then there these they this those though through " +
  "under until upon very were what when whenever where whether which while whom whose will with within without would your yours you the and " +
  "for are was has had its our out can may not but any all one two own per via who why how"
).split(/\s+/));

const MIN_LEN = 4;

// Light suffix stemmer (two passes, then a trailing "e"). "cancels" and "cancelled" -> "cancel", "decides" and "deciding" -> "decid",
// "code" and "codes" -> "cod". Irregular forms ("sent" / "send") and nominalisations ("decision" / "decide") do not match.
export function stem(word: string): string {
  let w = word.toLowerCase();
  for (let pass = 0; pass < 2; pass++) {
    let stripped = false;
    for (const suf of ["ing", "ed", "ly", "s"]) {
      if (w.length - suf.length >= 3 && w.endsWith(suf) && !(suf === "s" && w.endsWith("ss"))) { w = w.slice(0, -suf.length); stripped = true; break; }
    }
    if (stripped && w.length > 4 && w[w.length - 1] === w[w.length - 2]) w = w.slice(0, -1);
    if (!stripped) break;
  }
  if (w.length > 3 && w.endsWith("e")) w = w.slice(0, -1);
  return w;
}

// Lowercased letter-only tokens of the A8-normalized text (hyphens and apostrophes split words; digits are ignored: D3 owns quantities).
export function words(text: string): string[] { return normalizeText(text).match(/[a-z]+/g) ?? []; }
export const isContent = (w: string) => w.length >= MIN_LEN && !STOPWORDS.has(w);
export function contentWords(text: string): string[] { return words(text).filter(isContent); }
export function contentStems(text: string): Set<string> { return new Set(contentWords(text).map(stem)); }
