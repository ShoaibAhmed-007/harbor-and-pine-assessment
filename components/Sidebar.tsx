"use client";

import { useEffect, useRef, useState } from "react";
import { groupByDay } from "@/lib/ui/group";
import type { UiSession } from "@/lib/shared/types";

// Left sidebar (A11): new conversation, history grouped by day, rename, delete. On small screens it is a drawer: hidden
// from the tab order when closed, with focus trapped and Escape to close when open.
export interface SidebarProps {
  sessions: UiSession[]; activeId: string | null; busy: boolean; error: string | null; drawerOpen: boolean;
  onClose: () => void; onNew: () => void; onSelect: (id: string) => void;
  onRename: (id: string, title: string) => Promise<void>; onDelete: (id: string) => Promise<void>;
}

export default function Sidebar(p: SidebarProps) {
  const [renaming, setRenaming] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [confirming, setConfirming] = useState<string | null>(null);
  const ref = useRef<HTMLElement>(null);

  useEffect(() => {
    if (!p.drawerOpen) return;
    const el = ref.current;
    const focusables = () => [...(el?.querySelectorAll<HTMLElement>("button, input, [href]") ?? [])].filter((x) => !x.hasAttribute("disabled"));
    focusables()[0]?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") { p.onClose(); return; }
      if (e.key !== "Tab") return;
      const f = focusables(); if (!f.length) return;
      const first = f[0], last = f[f.length - 1];
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [p.drawerOpen, p]);

  async function commitRename(id: string) {
    const title = draft.trim();
    setRenaming(null);
    if (title) await p.onRename(id, title);
  }

  const groups = groupByDay(p.sessions);
  return (
    <>
      {p.drawerOpen && <div aria-hidden="true" onClick={p.onClose} className="fixed inset-0 z-30 bg-black/40 md:hidden" />}
      <aside id="sidebar" ref={ref} aria-label="Conversations"
        className={`${p.drawerOpen ? "fixed inset-y-0 left-0 z-40 flex w-80 max-w-[85vw]" : "hidden"} flex-col border-r border-slate-200 bg-white md:static md:z-auto md:flex md:w-72 md:max-w-none`}>
        {/* aria-modal belongs on a dialog, which is not allowed on <aside>: the drawer content is the dialog while it is open */}
        <div role={p.drawerOpen ? "dialog" : undefined} aria-modal={p.drawerOpen ? true : undefined} aria-label={p.drawerOpen ? "Conversations" : undefined} className="flex min-h-0 flex-1 flex-col">
        <div className="flex items-center gap-2 border-b border-slate-200 p-3">
          <button type="button" onClick={() => { p.onNew(); p.onClose(); }} disabled={p.busy}
            className="flex-1 rounded bg-[var(--pine)] px-3 py-2 text-sm font-semibold text-white disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--navy)]">
            New conversation
          </button>
          <button type="button" onClick={p.onClose} aria-label="Close conversations" className="rounded p-2 text-slate-700 hover:bg-slate-100 md:hidden"><span aria-hidden="true">✕</span></button>
        </div>
        {p.error && <p role="alert" className="m-2 rounded bg-red-50 p-2 text-xs text-red-900">{p.error}</p>}
        <nav aria-label="Conversation history" className="flex-1 overflow-y-auto p-2">
          {groups.length === 0 && <p className="p-2 text-sm text-slate-600">No conversations yet.</p>}
          {groups.map((g) => (
            <div key={g.label} className="mb-3">
              <h2 className="px-2 py-1 text-xs font-semibold uppercase tracking-wide text-slate-600">{g.label}</h2>
              <ul>
                {g.sessions.map((s) => (
                  <li key={s.id} className={`group rounded ${s.id === p.activeId ? "bg-emerald-50" : ""}`}>
                    {renaming === s.id ? (
                      <input autoFocus aria-label={`New title for ${s.title}`} value={draft} maxLength={120} onChange={(e) => setDraft(e.target.value)}
                        onKeyDown={(e) => { if (e.key === "Enter") commitRename(s.id); if (e.key === "Escape") setRenaming(null); }} onBlur={() => commitRename(s.id)}
                        className="w-full rounded border border-slate-400 px-2 py-1 text-sm focus-visible:outline-2 focus-visible:outline-[var(--navy)]" />
                    ) : confirming === s.id ? (
                      <div className="p-2 text-sm" role="group" aria-label={`Confirm deleting ${s.title}`}>
                        <p className="truncate">Delete &ldquo;{s.title}&rdquo;?</p>
                        <div className="mt-1 flex gap-2">
                          <button type="button" onClick={async () => { setConfirming(null); await p.onDelete(s.id); }} className="rounded bg-red-700 px-2 py-1 text-xs font-semibold text-white">Delete</button>
                          <button type="button" onClick={() => setConfirming(null)} className="rounded border border-slate-400 px-2 py-1 text-xs">Cancel</button>
                        </div>
                      </div>
                    ) : (
                      <div className="flex items-center">
                        <button type="button" onClick={() => { p.onSelect(s.id); p.onClose(); }} disabled={p.busy} aria-current={s.id === p.activeId ? "true" : undefined}
                          className="min-w-0 flex-1 truncate rounded px-2 py-2 text-left text-sm text-slate-900 hover:bg-slate-100 disabled:opacity-60 focus-visible:outline-2 focus-visible:outline-[var(--navy)]">
                          {s.title}
                        </button>
                        <button type="button" aria-label={`Rename conversation ${s.title}`} onClick={() => { setDraft(s.title); setRenaming(s.id); }}
                          className="flex min-h-9 min-w-9 items-center justify-center rounded text-slate-600 hover:bg-slate-200 focus-visible:outline-2 focus-visible:outline-[var(--navy)]"><svg aria-hidden="true" viewBox="0 0 20 20" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="1.6"><path d="M13.5 3.5l3 3L7 16H4v-3l9.5-9.5z" strokeLinejoin="round" /></svg></button>
                        <button type="button" aria-label={`Delete conversation ${s.title}`} onClick={() => setConfirming(s.id)}
                          className="flex min-h-9 min-w-9 items-center justify-center rounded text-slate-600 hover:bg-slate-200 focus-visible:outline-2 focus-visible:outline-[var(--navy)]"><svg aria-hidden="true" viewBox="0 0 20 20" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="1.6"><path d="M4 6h12M8 6V4h4v2m-6 0l.7 10h6.6L14 6" strokeLinejoin="round" strokeLinecap="round" /></svg></button>
                      </div>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </nav>
        </div>
      </aside>
    </>
  );
}
