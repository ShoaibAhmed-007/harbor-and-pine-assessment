"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import AtmosphereSelect from "./atmosphere/AtmosphereSelect";

// Header: title (mobile), drawer button, an Admin link for admins only (SPEC A11; the server still enforces access), user menu with sign-out.
export default function Header({ email, onSignOut, onMenu, menuOpen, isAdmin = false, atmosphere, onAtmosphere }: { email: string; onSignOut: () => void; onMenu: () => void; menuOpen: boolean; isAdmin?: boolean; atmosphere?: string; onAtmosphere?: (id: string) => void }) {
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => { if (!wrap.current?.contains(e.target as Node)) setOpen(false); };
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("mousedown", onDoc); document.addEventListener("keydown", onKey);
    return () => { document.removeEventListener("mousedown", onDoc); document.removeEventListener("keydown", onKey); };
  }, [open]);
  return (
    <header className="relative z-20 flex items-center gap-2 px-3 py-2.5 text-[var(--on-dark)] md:px-6">
      <button type="button" onClick={onMenu} aria-label="Open conversations" aria-expanded={menuOpen} aria-controls="sidebar"
        className="hp-press flex min-h-10 min-w-10 items-center justify-center rounded-full border border-[rgba(217,198,154,0.28)] bg-[rgba(6,26,20,0.45)] p-2 backdrop-blur-md hover:bg-[rgba(6,26,20,0.6)] md:hidden"><svg aria-hidden="true" viewBox="0 0 20 20" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round"><path d="M3 6h14M3 10h14M3 14h14" /></svg></button>
      <h1 className="sr-only">Harbor &amp; Pine Ops Assistant</h1>
      {atmosphere && onAtmosphere && <AtmosphereSelect value={atmosphere} onChange={onAtmosphere} />}
      <span className="flex-1" aria-hidden="true" />
      {isAdmin && (
        <Link href="/admin" className="hp-press min-h-10 rounded-full border border-[rgba(217,198,154,0.28)] bg-[rgba(6,26,20,0.45)] px-4 py-2 text-sm font-medium text-[var(--on-dark)] backdrop-blur-md hover:bg-[rgba(6,26,20,0.6)]">Admin</Link>
      )}
      <div ref={wrap} className="relative">
        <button type="button" aria-label={`Account menu for ${email || "your account"}`} aria-haspopup="true" aria-expanded={open} onClick={() => setOpen((v) => !v)}
          className="hp-press flex min-h-10 items-center gap-2 rounded-full border border-[rgba(217,198,154,0.28)] bg-[rgba(6,26,20,0.45)] py-1 pl-1.5 pr-3 text-sm text-[var(--on-dark)] backdrop-blur-md hover:bg-[rgba(6,26,20,0.6)]">
          <span aria-hidden="true" className="flex h-7 w-7 items-center justify-center rounded-full bg-[var(--sage-l)] text-sm font-semibold text-[var(--rf-1)]">{(email || "?").charAt(0).toUpperCase()}</span>
          <span className="inline-block max-w-[10rem] truncate max-sm:hidden">{email || "Account"}</span><span className="sm:hidden">Account</span> <span aria-hidden="true" className="text-xs opacity-70">▾</span>
        </button>
        {open && (
          <div role="group" aria-label="Account" className="hp-rise absolute right-0 z-30 mt-2 w-60 rounded-lg border border-[var(--stone)] bg-[var(--parch)] p-2 text-sm text-[var(--ink-g)] shadow-[0_20px_44px_-18px_rgba(0,0,0,0.7)]">
            <p className="truncate px-2 py-1 text-xs text-[#4d5c4b]">Signed in as {email}</p>
            <button type="button" onClick={onSignOut} className="mt-1 w-full rounded-md px-2 py-2 text-left font-medium hover:bg-[var(--parch-2)]">Sign out</button>
          </div>
        )}
      </div>
    </header>
  );
}
