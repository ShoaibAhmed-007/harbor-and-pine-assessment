"use client";

import { useEffect, useRef, useState } from "react";
import { groupByDay } from "@/lib/ui/group";
import type { UiSession } from "@/lib/shared/types";
import Link from "next/link";
import BrandMark from "./BrandMark";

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
  const iconBtn = "flex min-h-9 min-w-9 items-center justify-center rounded-md text-[var(--on-dark-mid)] transition-colors hover:bg-[var(--rf-3)] hover:text-[var(--on-dark)]";
  return (
    <>
      {p.drawerOpen && <div aria-hidden="true" onClick={p.onClose} className="fixed inset-0 z-30 bg-[#030d09]/70 md:hidden" />}
      <aside id="sidebar" ref={ref} aria-label="Conversations"
        className={`${p.drawerOpen ? "hp-slide fixed inset-y-0 left-0 z-40 flex w-80 max-w-[85vw]" : "hidden"} flex-col border-r border-[rgba(168,190,154,0.14)] bg-[rgba(5,24,18,0.9)] text-[var(--on-dark)] backdrop-blur-2xl md:static md:bg-[rgba(5,24,18,0.5)] md:z-auto md:flex md:w-72 md:max-w-none`}>
        {/* aria-modal belongs on a dialog, which is not allowed on <aside>: the drawer content is the dialog while it is open */}
        <div role={p.drawerOpen ? "dialog" : undefined} aria-modal={p.drawerOpen ? true : undefined} aria-label={p.drawerOpen ? "Conversations" : undefined} className="flex min-h-0 flex-1 flex-col">
        <div aria-hidden="true" className="flex items-center gap-3 px-5 pb-4 pt-5">
          <BrandMark className="h-8 w-8 text-[var(--sun)]" />
          <div className="leading-tight"><p className="font-serif text-xl text-[var(--on-dark)]">Harbor &amp; Pine</p><p className="text-[10px] font-semibold uppercase tracking-[0.24em] text-[var(--on-dark-low)]">Operations</p></div>
        </div>
        <div className="flex items-center gap-2 px-4 pb-4">
          <button type="button" onClick={() => { p.onNew(); p.onClose(); }} disabled={p.busy}
            className="hp-press flex flex-1 items-center justify-center gap-2 rounded-full border border-[rgba(217,198,154,0.4)] bg-gradient-to-b from-[#2a6a49] to-[#1b5038] px-3 py-2.5 text-sm font-medium text-[var(--on-dark)] shadow-[inset_0_1px_0_rgba(255,255,255,0.22),0_10px_24px_-12px_rgba(0,0,0,0.8)] hover:from-[#2f7752] hover:to-[#1f5c40] disabled:opacity-50">
            <svg aria-hidden="true" viewBox="0 0 20 20" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><path d="M10 4v12M4 10h12" /></svg>New conversation
          </button>
          <button type="button" onClick={p.onClose} aria-label="Close conversations" className={`${iconBtn} h-10 w-10 border border-[var(--line-dark)] md:hidden`}><span aria-hidden="true">✕</span></button>
        </div>
        <div className="px-4 pb-3">
          <Link href="/library" onClick={p.onClose} className="hp-press flex items-center gap-2 rounded-full border border-[rgba(168,190,154,0.22)] px-3 py-2 text-sm text-[var(--on-dark-mid)] hover:bg-white/[0.06] hover:text-[var(--on-dark)]">
            <svg aria-hidden="true" viewBox="0 0 20 20" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"><path d="M4 4.5A1.5 1.5 0 0 1 5.5 3H16v13H5.5A1.5 1.5 0 0 0 4 17.5v-13Z" /><path d="M4 17.5A1.5 1.5 0 0 1 5.5 16H16M8 7h5" /></svg>SOP Library
          </Link>
        </div>
        {p.error && <p role="alert" className="mx-4 mb-2 rounded-md border border-red-300/40 bg-[#3A1A17] p-2.5 text-xs text-red-100">{p.error}</p>}
        <nav aria-label="Conversation history" className="flex-1 overflow-y-auto px-3 pb-3">
          {groups.length === 0 && <p className="px-2 py-4 text-sm leading-relaxed text-[var(--on-dark-mid)]">No conversations yet. Your questions will be listed here.</p>}
          {groups.map((g) => (
            <div key={g.label} className="mb-3">
              <h2 className="px-2 py-1.5 font-sans text-[11px] font-semibold uppercase tracking-[0.16em] text-[var(--on-dark-low)]">{g.label}</h2>
              <ul>
                {g.sessions.map((s) => (
                  <li key={s.id} className={`group relative rounded-md transition-colors ${s.id === p.activeId ? "bg-white/[0.09] before:absolute before:inset-y-1.5 before:left-0 before:w-[3px] before:rounded-full before:bg-[var(--brass-m)]" : "hover:bg-white/[0.06]"}`}>
                    {renaming === s.id ? (
                      <input autoFocus aria-label={`New title for ${s.title}`} value={draft} maxLength={120} onChange={(e) => setDraft(e.target.value)}
                        onKeyDown={(e) => { if (e.key === "Enter") commitRename(s.id); if (e.key === "Escape") setRenaming(null); }} onBlur={() => commitRename(s.id)}
                        className="w-full rounded-md border border-[var(--sage-l)] bg-[var(--parch)] px-3 py-2 text-sm text-[var(--ink-g)]" />
                    ) : confirming === s.id ? (
                      <div className="p-3 text-sm text-[var(--on-dark)]" role="group" aria-label={`Confirm deleting ${s.title}`}>
                        <p className="truncate">Delete &ldquo;{s.title}&rdquo;?</p>
                        <div className="mt-2 flex gap-2">
                          <button type="button" onClick={async () => { setConfirming(null); await p.onDelete(s.id); }} className="rounded-md bg-[#B4513F] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#c25f4c]">Delete</button>
                          <button type="button" onClick={() => setConfirming(null)} className="rounded-md border border-[var(--line-dark)] px-3 py-1.5 text-xs text-[var(--on-dark)] hover:bg-[var(--rf-3)]">Cancel</button>
                        </div>
                      </div>
                    ) : (
                      <div className="flex items-center">
                        <button type="button" onClick={() => { p.onSelect(s.id); p.onClose(); }} disabled={p.busy} aria-current={s.id === p.activeId ? "true" : undefined}
                          className="min-w-0 flex-1 truncate rounded-md px-3 py-2.5 text-left text-sm text-[var(--on-dark)] disabled:opacity-60">
                          {s.title}
                        </button>
                        <button type="button" aria-label={`Rename conversation ${s.title}`} onClick={() => { setDraft(s.title); setRenaming(s.id); }} className={iconBtn}><svg aria-hidden="true" viewBox="0 0 20 20" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="1.6"><path d="M13.5 3.5l3 3L7 16H4v-3l9.5-9.5z" strokeLinejoin="round" /></svg></button>
                        <button type="button" aria-label={`Delete conversation ${s.title}`} onClick={() => setConfirming(s.id)} className={iconBtn}><svg aria-hidden="true" viewBox="0 0 20 20" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="1.6"><path d="M4 6h12M8 6V4h4v2m-6 0l.7 10h6.6L14 6" strokeLinejoin="round" strokeLinecap="round" /></svg></button>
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
