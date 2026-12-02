"use client";

import { useEffect, useRef, useState } from "react";
import { buildGuestReply, type DraftContext } from "@/lib/shared/guest-reply";
import { useSources } from "./SourcesContext";
import type { UiAnswer } from "@/lib/shared/types";

// Optional guest reply draft under a verified answer (B1). Built only from the verified claims (lib/shared/guest-reply.ts); collapsed by default.
export default function GuestReplyDraft({ answer, idBase }: { answer: UiAnswer; idBase: string }) {
  const { get } = useSources();
  // The draft is checked against what the answer's cited sections say, loaded for the answer's STORED property (never the current selector).
  const ids = [...new Set(answer.claims.map((c) => c.section_id))];
  const entries = ids.map((id) => get(id, answer.property_scope));
  const sections: DraftContext["sections"] = {};
  ids.forEach((id, i) => { const e = entries[i]; if (e?.status === "ready") sections[id] = { heading_path: e.info.heading_path, content_md: e.info.scope?.expansion === "disabled" ? null : e.info.content_md }; });
  const pending = entries.some((e) => !e || e.status === "loading");
  const reply = buildGuestReply(answer, { sections });
  const [open, setOpen] = useState(false);
  const [text, setText] = useState<string | null>(null);
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
  const area = useRef<HTMLTextAreaElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);

  if (pending && ids.length) return null;                                  // sources still loading: no draft decision yet
  if (reply.kind === "none") {
    if (reply.reason === "needs_review") return <p role="note" data-testid="guest-reply-review" className="rounded-lg border border-[var(--stone)] bg-[var(--parch-2)] px-4 py-3 text-sm text-[var(--ink-g)]">No guest reply draft is offered because the verified statements are specific to a property, mix several properties or could not be checked. Staff must review the source cards before replying to the guest.</p>;
    return reply.reason === "conflict"
      ? <p role="note" data-testid="guest-reply-unavailable" className="rounded-lg border border-[var(--stone)] bg-[var(--parch-2)] px-4 py-3 text-sm text-[var(--ink-g)]">No guest reply draft is offered because the SOPs conflict or are ambiguous on this question. Confirm which SOP applies before replying to the guest.</p>
      : null;
  }
  const value = text ?? reply.text;
  const done = (s: "copied" | "failed") => { setState(s); if (timer.current) clearTimeout(timer.current); timer.current = setTimeout(() => setState("idle"), 2500); };
  async function copy() {
    try {
      if (!navigator.clipboard?.writeText) throw new Error("no clipboard");
      await navigator.clipboard.writeText(value);
      done("copied");
    } catch { area.current?.focus(); area.current?.select(); done("failed"); }
  }
  return (
    <section aria-label="Guest reply draft" data-testid="guest-reply" className="hp-parchment rounded-lg text-sm shadow-[0_16px_40px_-28px_rgba(0,0,0,0.9)]">
      <button type="button" aria-expanded={open} aria-controls={`${idBase}-reply`} onClick={() => setOpen((v) => !v)}
        className="hp-press flex w-full items-center justify-between gap-3 rounded-lg px-5 py-3 text-left font-medium text-[var(--rf-2)] focus-visible:outline-2 focus-visible:outline-[var(--rf-3)]">
        <span>{open ? "Hide guest reply draft" : "Draft a guest reply"} <span className="font-normal text-slate-600">(optional)</span></span>
        <span aria-hidden="true" className="text-xs">{open ? "▴" : "▾"}</span>
      </button>
      {open && (
        <div id={`${idBase}-reply`} className="space-y-3 border-t border-[var(--line-light)] px-5 pb-4 pt-3">
          <p className="text-xs text-slate-700">Built only from the verified SOP statements above. Review and edit before sending; fill in the {"{placeholders}"}.
            {reply.scopeLabel && <> Written for <strong>{reply.scopeLabel}</strong>.</>}</p>
          {reply.notes.length > 0 && (
            <ul role="note" aria-label="Before you send" className="space-y-1 rounded-md border border-amber-800/30 border-l-[4px] border-l-[var(--brass-m)] bg-[#F2EBD3] px-3 py-2 text-xs text-[var(--ink-g)]">
              {reply.notes.map((n, i) => <li key={i}>{n}</li>)}
            </ul>
          )}
          <label htmlFor={`${idBase}-text`} className="sr-only">Guest reply draft</label>
          <textarea id={`${idBase}-text`} ref={area} value={value} onChange={(e) => setText(e.target.value)} rows={Math.min(14, value.split("\n").length + 1)}
            className="w-full resize-y rounded-md border border-[var(--stone)] bg-[#FAF8F0] px-3 py-2 font-sans text-[14px] leading-relaxed text-[var(--ink-g)] focus-visible:outline-2 focus-visible:outline-[var(--rf-3)]" />
          <div className="flex flex-wrap items-center gap-3">
            <button type="button" onClick={() => void copy()}
              className="hp-press rounded-full border border-[var(--rf-3)] bg-[var(--rf-3)] px-4 py-1.5 text-xs font-semibold text-[var(--parch)] hover:bg-[#226244] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--rf-3)]">
              {state === "copied" ? "Copied ✓" : "Copy draft"}
            </button>
            <span role="status" aria-live="polite" data-testid="copy-status" className={`text-xs ${state === "failed" ? "text-red-900" : "text-[var(--rf-3)]"}`}>
              {state === "copied" ? "Draft copied to the clipboard." : state === "failed" ? "Copy is not available here. The text is selected: press Ctrl/Cmd+C." : ""}
            </span>
          </div>
        </div>
      )}
    </section>
  );
}
