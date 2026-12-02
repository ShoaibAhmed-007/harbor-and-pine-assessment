"use client";

import { useEffect, useRef, useState } from "react";

const MAX = 2000;

// The only submit path. While a turn is pending the form is disabled, which stops accidental double submits from this tab.
// It does NOT solve server-side concurrency (two tabs or clients can still race; see DECISIONS.md).
export default function Composer({ pending, onSend, scopeLabel, initialText }: { pending: boolean; onSend: (q: string) => void; scopeLabel?: string; initialText?: string }) {
  const [text, setText] = useState(initialText ?? "");   // a question pre-filled by "Ask about this SOP"; the user still sends it
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => { const el = ref.current; if (el) { el.style.height = "auto"; el.style.height = `${Math.min(el.scrollHeight, 160)}px`; } }, [text]);   // grows with the text, up to 160px
  const count = [...text].length;
  const ok = text.trim().length > 0 && count <= MAX && !pending;

  function submit() {
    if (!ok) return;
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
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); submit(); } }}
              className="max-h-40 min-h-[2.75rem] flex-1 resize-none bg-transparent py-2.5 text-[15px] leading-6 text-[var(--on-dark)] placeholder:text-[rgba(238,240,226,0.66)] focus-visible:!outline-none disabled:opacity-70" />
            <button type="submit" disabled={!ok} data-pending={pending ? "true" : "false"} aria-label={pending ? "Working…" : "Send"}
              className="hp-send flex h-11 w-11 shrink-0 items-center justify-center rounded-full focus-visible:outline-[var(--sun)]">
              {pending
                ? <svg aria-hidden="true" viewBox="0 0 24 24" className="hp-spin h-5 w-5" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round"><circle cx="12" cy="12" r="8" opacity="0.25" /><path d="M20 12a8 8 0 0 0-8-8" /></svg>
                : <svg aria-hidden="true" viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round"><path d="M12 19V5M5 12l7-7 7 7" /></svg>}
            </button>
          </div>
        </div>
        <p id="composer-help" className="mt-3 px-1 text-center text-xs text-[var(--on-dark-mid)] [text-shadow:0_1px_8px_rgba(0,0,0,0.6)]">
          Enter to send, Shift+Enter for a new line.{count > MAX - 200 && <span className="ml-2 font-semibold text-[var(--sun)]" aria-live="polite">{count}/{MAX}</span>}
          <span className="block">Answers come only from the SOPs. Always check the source before replying to a guest.</span>
        </p>
      </div>
    </form>
  );
}
