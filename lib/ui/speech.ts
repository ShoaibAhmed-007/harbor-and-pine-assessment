// Browser speech recognition (Web Speech API) helpers for the chat composer. Client-only and dependency-free. TypeScript's DOM library has no
// SpeechRecognition constructor, so the small part used here is declared locally. The recognized text is only ever put into the textarea;
// nothing here sends a message.
export interface SpeechAlternativeLike { transcript: string }
export interface SpeechResultLike { isFinal: boolean; length: number; [i: number]: SpeechAlternativeLike }
export interface SpeechResultListLike { length: number; [i: number]: SpeechResultLike }
export interface SpeechResultEventLike { results: SpeechResultListLike }
export interface SpeechErrorEventLike { error: string }
export interface SpeechRecognitionLike {
  lang: string; continuous: boolean; interimResults: boolean; maxAlternatives: number;
  onresult: ((e: SpeechResultEventLike) => void) | null;
  onerror: ((e: SpeechErrorEventLike) => void) | null;
  onend: (() => void) | null;
  start(): void; stop(): void; abort(): void;
}
export type SpeechRecognitionCtor = new () => SpeechRecognitionLike;

export function getSpeechRecognition(win: unknown = typeof window === "undefined" ? undefined : window): SpeechRecognitionCtor | null {
  const w = win as { SpeechRecognition?: SpeechRecognitionCtor; webkitSpeechRecognition?: SpeechRecognitionCtor } | undefined;
  return w?.SpeechRecognition ?? w?.webkitSpeechRecognition ?? null;
}

// The browser's language when it is English, otherwise en-US (the application and its SOPs are English).
export function speechLang(browserLanguage: string | undefined | null): string {
  const l = (browserLanguage ?? "").trim();
  return /^en(-|_|$)/i.test(l) ? l.replace("_", "-") : "en-US";
}

// Final and interim text of one recognition session (all results so far).
export function transcriptParts(results: SpeechResultListLike): { final: string; interim: string } {
  let final = "", interim = "";
  for (let i = 0; i < results.length; i++) {
    const r = results[i];
    const t = r[0]?.transcript ?? "";
    if (r.isFinal) final += t; else interim += t;
  }
  return { final, interim };
}

// Appends spoken text to the draft that existed when listening started: one space between them, the draft untouched, the total capped at `max`
// characters (counted as code points, like the composer's counter).
export function mergeTranscript(draft: string, spoken: string, max: number): string {
  const add = spoken.replace(/\s+/g, " ").trim();
  if (!add) return draft;
  const sep = draft && !/\s$/.test(draft) ? " " : "";
  const room = max - [...draft].length - sep.length;
  if (room <= 0) return draft;
  return draft + sep + [...add].slice(0, room).join("");
}

// Messages for the recognition error codes. "aborted" is a deliberate stop and shows nothing.
export function speechErrorMessage(code: string): string | null {
  switch (code) {
    case "aborted": return null;
    case "not-allowed":
    case "service-not-allowed": return "Microphone access was denied. Allow the microphone for this site in your browser settings to dictate.";
    case "audio-capture": return "No microphone was found. Connect one and try again.";
    case "no-speech": return "No speech was heard. Try again.";
    case "network": return "Voice recognition needs a network connection. Check your connection and try again.";
    case "language-not-supported": return "This browser cannot recognize that language.";
    default: return "Voice input stopped because of an error. You can type your question instead.";
  }
}
