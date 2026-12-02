"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { getSpeechRecognition, mergeTranscript, speechErrorMessage, speechLang, transcriptParts, type SpeechRecognitionLike } from "@/lib/ui/speech";

const MAX = 2000;
const noSubscribe = () => () => {};   // browser support does not change while the page is open

// The only submit path. While a turn is pending the form is disabled, which stops accidental double submits from this tab.
// It does NOT solve server-side concurrency (two tabs or clients can still race; see DECISIONS.md).
export default function Composer({ pending, onSend, scopeLabel, initialText }: { pending: boolean; onSend: (q: string) => void; scopeLabel?: string; initialText?: string }) {
  const [text, setText] = useState(initialText ?? "");   // a question pre-filled by "Ask about this SOP"; the user still sends it
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => { const el = ref.current; if (el) { el.style.height = "auto"; el.style.height = `${Math.min(el.scrollHeight, 160)}px`; } }, [text]);   // grows with the text, up to 160px
  const count = [...text].length;
  const ok = text.trim().length > 0 && count <= MAX && !pending;

  // Voice input (browser speech recognition). It only fills the textarea; sending stays the user's action.
  const supported = useSyncExternalStore<boolean | null>(noSubscribe, () => getSpeechRecognition() !== null, () => null);   // null on the server and during hydration, so the markup matches
  const [listening, setListening] = useState(false);
  const [voiceMessage, setVoiceMessage] = useState<string | null>(null);
  const recRef = useRef<SpeechRecognitionLike | null>(null);
  function abortVoice() {
    const rec = recRef.current;
    if (!rec) return;
    recRef.current = null;
    rec.onresult = null; rec.onerror = null; rec.onend = null;
    try { rec.abort(); } catch { /* already stopped */ }
    setListening(false);
  }
  useEffect(() => () => { const rec = recRef.current; if (rec) { recRef.current = null; rec.onresult = null; rec.onerror = null; rec.onend = null; try { rec.abort(); } catch { /* already stopped */ } } }, []);
  useEffect(() => { if (pending) abortVoice(); }, [pending]);
  function toggleVoice() {
    if (recRef.current) { try { recRef.current.stop(); } catch { abortVoice(); } return; }   // stop() lets the last result arrive
    const Ctor = getSpeechRecognition();
    if (!Ctor || pending) return;
    setVoiceMessage(null);
    const draft = text;                                    // what the user had typed when listening started; it is never overwritten
    const rec = new Ctor();
    rec.lang = speechLang(typeof navigator === "undefined" ? "" : navigator.language);
    rec.continuous = false; rec.interimResults = true; rec.maxAlternatives = 1;
    rec.onresult = (e) => { const { final, interim } = transcriptParts(e.results); setText(mergeTranscript(draft, final + (interim ? ` ${interim}` : ""), MAX)); };
    rec.onerror = (e) => { setVoiceMessage(speechErrorMessage(e.error)); };
    rec.onend = () => { if (recRef.current === rec) recRef.current = null; setListening(false); };
    recRef.current = rec;
    try { rec.start(); setListening(true); }
    catch { recRef.current = null; setVoiceMessage(speechErrorMessage("other")); }
  }

  function submit() {
    if (!ok) return;
    abortVoice();
    const q = text.trim();
    setText("");
    onSend(q);
  }
  return (
    <form onSubmit={(e) => { e.preventDefault(); submit(); }} className="relative z-10 px-3 pt-1 pb-[max(1rem,env(safe-area-inset-bottom))] md:px-6" aria-label="Ask a question">
      <label htmlFor="composer" className="sr-only">Ask a question about the Harbor &amp; Pine SOPs</label>
      <div className="mx-auto max-w-3xl">
        {scopeLabel && <p data-testid="scope-indicator" className="mb-2 px-3 text-xs text-[var(--on-dark-mid)] [text-shadow:0_1px_8px_rgba(0,0,0,0.6)]">Answering for: <span className="font-medium text-[var(--sun)]">{scopeLabel}</span></p>}
        <div className="hp-composer" data-pending={pending ? "true" : "false"}>
          <span aria-hidden="true" className="hp-composer-glow" />
          <div className="hp-composer-capsule flex items-end gap-2 py-2 pl-5 pr-2">
            <textarea id="composer" ref={ref} value={text} rows={1} autoFocus={Boolean(initialText)} maxLength={MAX} disabled={pending} aria-describedby="composer-help"
              placeholder="Ask about any SOP…"
              onChange={(e) => { if (recRef.current) abortVoice(); setText(e.target.value); }}   /* typing ends dictation so the draft is never overwritten */
              onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); submit(); } }}
              className="max-h-40 min-h-[2.75rem] flex-1 resize-none bg-transparent py-2.5 text-[15px] leading-6 text-[var(--on-dark)] placeholder:text-[rgba(238,240,226,0.66)] focus-visible:!outline-none disabled:opacity-70" />
            {supported && (
              <button type="button" onClick={toggleVoice} disabled={pending} aria-pressed={listening} data-listening={listening ? "true" : "false"} data-testid="voice-button"
                aria-label={listening ? "Stop voice input" : "Start voice input"}
                className="hp-mic flex h-11 w-11 shrink-0 items-center justify-center rounded-full focus-visible:outline-[var(--sun)]">
                <svg aria-hidden="true" viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><rect x="9" y="3" width="6" height="11" rx="3" /><path d="M5 11a7 7 0 0 0 14 0M12 18v3" /></svg>
              </button>
            )}
            <button type="submit" disabled={!ok} data-pending={pending ? "true" : "false"} aria-label={pending ? "Working…" : "Send"}
              className="hp-send flex h-11 w-11 shrink-0 items-center justify-center rounded-full focus-visible:outline-[var(--sun)]">
              {pending
                ? <svg aria-hidden="true" viewBox="0 0 24 24" className="hp-spin h-5 w-5" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round"><circle cx="12" cy="12" r="8" opacity="0.25" /><path d="M20 12a8 8 0 0 0-8-8" /></svg>
                : <svg aria-hidden="true" viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round"><path d="M12 19V5M5 12l7-7 7 7" /></svg>}
            </button>
          </div>
        </div>
        <p role="status" aria-live="polite" data-testid="voice-status" className="mt-2 px-3 text-xs text-[var(--sun)] [text-shadow:0_1px_8px_rgba(0,0,0,0.6)]">{listening ? "Listening… speak your question, then review it before sending." : voiceMessage ?? ""}</p>
        <p id="composer-help" className="mt-3 px-1 text-center text-xs text-[var(--on-dark-mid)] [text-shadow:0_1px_8px_rgba(0,0,0,0.6)]">
          Enter to send, Shift+Enter for a new line.{count > MAX - 200 && <span className="ml-2 font-semibold text-[var(--sun)]" aria-live="polite">{count}/{MAX}</span>}
          {supported === true && <span data-testid="voice-privacy" className="block">Voice input uses your browser&apos;s speech recognition, which may send audio to the browser vendor&apos;s speech service.</span>}
          {supported === false && <span data-testid="voice-unsupported" className="block">Voice input isn&apos;t available in this browser; you can type your question.</span>}
          <span className="block">Answers come only from the SOPs. Always check the source before replying to a guest.</span>
        </p>
      </div>
    </form>
  );
}
