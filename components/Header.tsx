"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";

// Header: title, mobile drawer button, an Admin link for admins only (SPEC A11; the server still enforces access), user menu with sign-out.
export default function Header({ email, onSignOut, onMenu, menuOpen, isAdmin = false }: { email: string; onSignOut: () => void; onMenu: () => void; menuOpen: boolean; isAdmin?: boolean }) {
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
    <header className="flex items-center gap-2 border-b border-slate-200 bg-[var(--navy)] px-3 py-2 text-white">
      <button type="button" onClick={onMenu} aria-label="Open conversations" aria-expanded={menuOpen} aria-controls="sidebar"
        className="min-h-10 min-w-10 rounded p-2 hover:bg-white/10 focus-visible:outline-2 focus-visible:outline-white md:hidden"><span aria-hidden="true">☰</span></button>
      <h1 className="flex-1 truncate text-base font-semibold">Harbor &amp; Pine Ops Assistant</h1>
      {isAdmin && (
        <Link href="/admin" className="min-h-10 rounded px-3 py-2 text-sm font-medium hover:bg-white/10 focus-visible:outline-2 focus-visible:outline-white">Admin</Link>
      )}
      <div ref={wrap} className="relative">
        <button type="button" aria-label={`Account menu for ${email || "your account"}`} aria-haspopup="true" aria-expanded={open} onClick={() => setOpen((v) => !v)}
          className="min-h-10 rounded px-3 py-1 text-sm hover:bg-white/10 focus-visible:outline-2 focus-visible:outline-white">
          <span className="inline-block max-w-[10rem] truncate align-middle max-sm:hidden">{email || "Account"}</span><span className="sm:hidden">Account</span> <span aria-hidden="true">▾</span>
        </button>
        {open && (
          <div role="group" aria-label="Account" className="absolute right-0 z-30 mt-1 w-56 rounded border border-slate-300 bg-white p-2 text-sm text-slate-900 shadow-lg">
            <p className="truncate px-2 py-1 text-xs text-slate-600">Signed in as {email}</p>
            <button type="button" onClick={onSignOut} className="mt-1 w-full rounded px-2 py-1 text-left font-medium hover:bg-slate-100 focus-visible:outline-2 focus-visible:outline-[var(--navy)]">Sign out</button>
          </div>
        )}
      </div>
    </header>
  );
}
