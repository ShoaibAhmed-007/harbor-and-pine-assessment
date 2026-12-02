"use client";

import { useEffect, useRef, useState } from "react";

const MAX = 2000;

// The only submit path. While a turn is pending the form is disabled, which stops accidental double submits from this tab.
// It does NOT solve server-side concurrency (two tabs or clients can still race; see DECISIONS.md).
export default function Composer({ pending, onSend }: { pending: boolean; onSend: (q: string) => void }) {
  const [text, setText] = useState("");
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
    <form onSubmit={(e) => { e.preventDefault(); submit(); }} className="border-t border-[var(--line-dark)] bg-[var(--rf-0)] px-3 pb-4 pt-3 md:px-6" aria-label="Ask a question">
      <label htmlFor="composer" className="sr-only">Ask a question about the Harbor &amp; Pine SOPs</label>
      <div className="mx-auto flex max-w-3xl items-end gap-2 rounded-xl border border-[var(--stone)] bg-[var(--parch)] p-2 shadow-[0_14px_40px_-22px_rgba(0,0,0,0.9)] transition-shadow focus-within:ring-2 focus-within:ring-[var(--sun)]">
        <textarea id="composer" ref={ref} value={text} rows={1} maxLength={MAX} disabled={pending} aria-describedby="composer-help"
          placeholder="Ask about any SOP…"
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); submit(); } }}
          className="max-h-40 min-h-[2.75rem] flex-1 resize-none bg-transparent px-2.5 py-2.5 text-[15px] leading-6 text-[var(--ink-g)] placeholder:text-[#566554] focus-visible:outline-none disabled:opacity-60" />
        <button type="submit" disabled={!ok} aria-label={pending ? "Working…" : "Send"}
          className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg bg-[var(--rf-3)] text-[var(--parch)] transition-colors hover:bg-[#226244] focus-visible:outline-[var(--rf-1)] disabled:cursor-not-allowed disabled:bg-[#C9CDB9] disabled:text-[#4B5948]">
          {pending
            ? <svg aria-hidden="true" viewBox="0 0 24 24" className="hp-breathe h-5 w-5" fill="currentColor"><circle cx="6" cy="12" r="2" /><circle cx="12" cy="12" r="2" /><circle cx="18" cy="12" r="2" /></svg>
            : <svg aria-hidden="true" viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><path d="M12 19V5M5 12l7-7 7 7" /></svg>}
        </button>
      </div>
      <p id="composer-help" className="mx-auto mt-2.5 max-w-3xl px-1 text-center text-xs text-[var(--on-dark-low)]">
        Enter to send, Shift+Enter for a new line.{count > MAX - 200 && <span className="ml-2 font-semibold text-[var(--sun)]" aria-live="polite">{count}/{MAX}</span>}
        <span className="block">Answers come only from the SOPs. Always check the source before replying to a guest.</span>
      </p>
    </form>
  );
}
