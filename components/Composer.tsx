"use client";

import { useRef, useState } from "react";

const MAX = 2000;

// The only submit path. While a turn is pending the form is disabled, which stops accidental double submits from this tab.
// It does NOT solve server-side concurrency (two tabs or clients can still race; see DECISIONS.md).
export default function Composer({ pending, onSend }: { pending: boolean; onSend: (q: string) => void }) {
  const [text, setText] = useState("");
  const ref = useRef<HTMLTextAreaElement>(null);
  const count = [...text].length;
  const ok = text.trim().length > 0 && count <= MAX && !pending;

  function submit() {
    if (!ok) return;
    const q = text.trim();
    setText("");
    onSend(q);
  }
  return (
    <form onSubmit={(e) => { e.preventDefault(); submit(); }} className="border-t border-slate-200 bg-white p-3" aria-label="Ask a question">
      <label htmlFor="composer" className="sr-only">Ask a question about the Harbor &amp; Pine SOPs</label>
      <div className="flex items-end gap-2">
        <textarea id="composer" ref={ref} value={text} rows={2} maxLength={MAX} disabled={pending} aria-describedby="composer-help"
          placeholder="Ask about an SOP, for example early check-in or damage deductions"
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); submit(); } }}
          className="min-h-[3rem] flex-1 resize-y rounded border border-slate-400 px-3 py-2 text-sm focus-visible:outline-2 focus-visible:outline-[var(--navy)] disabled:bg-slate-100" />
        <button type="submit" disabled={!ok}
          className="rounded bg-[var(--navy)] px-4 py-2 text-sm font-semibold text-white disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--navy)]">
          {pending ? "Working…" : "Send"}
        </button>
      </div>
      <p id="composer-help" className="mt-1 text-xs text-slate-600">
        Enter to send, Shift+Enter for a new line.{count > MAX - 200 && <span className="ml-2" aria-live="polite">{count}/{MAX}</span>}
      </p>
    </form>
  );
}
