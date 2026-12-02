// "Ask about this SOP": the question is built from the stored document title and heading only (no policy text), and is only pre-filled in the
// chat composer. The user sends it, so the normal retrieval, generation and verification pipeline answers it.
export const MAX_ASK_CHARS = 500;
export const askAboutDocument = (title: string) => `What are the key rules in ${title}?`;
export const askAboutSection = (title: string, heading: string) => `What does the “${heading}” section of ${title} say?`;
export const chatHref = (question: string) => `/?ask=${encodeURIComponent(question.slice(0, MAX_ASK_CHARS))}`;
// The chat page reads the pre-filled question from the URL: a plain string, trimmed, control characters removed, length-capped.
export function sanitizeAsk(v: string | string[] | undefined): string {
  const s = Array.isArray(v) ? v[0] : v;
  return typeof s === "string" ? s.replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, MAX_ASK_CHARS) : "";
}
