"use client";

import { useEffect, useRef, useState } from "react";
import { ATMOSPHERES, getAtmosphere, type AtmosphereIcon } from "@/lib/ui/atmospheres";

const PATHS: Record<AtmosphereIcon, string> = {
  canopy: "M10 17V8M10 8c0-2.5-1.7-4.2-4.2-4.2C5.8 6.3 7.5 8 10 8Zm0 3.5c0-2.5 1.7-4.2 4.2-4.2 0 2.5-1.7 4.2-4.2 4.2Z",
  wave: "M2.5 12c1.6-2 3.2-2 4.8 0s3.2 2 4.8 0 3.2-2 4.8 0M2.5 16c1.6-2 3.2-2 4.8 0s3.2 2 4.8 0 3.2-2 4.8 0M10 3v4",
  leaf: "M4 16c0-6 4-10.5 12-11-.3 7.6-4.6 11.3-10.5 10.6M4 16l5-5",
  peak: "M2 16l5-8 3 4 2.5-3.5L18 16Z",
  sun: "M10 6.2a3.8 3.8 0 1 0 0 7.6 3.8 3.8 0 0 0 0-7.6ZM10 1.8v2M10 16.2v2M1.8 10h2M16.2 10h2M4.2 4.2l1.4 1.4M14.4 14.4l1.4 1.4M4.2 15.8l1.4-1.4M14.4 5.6l1.4-1.4",
  dusk: "M3 14h14M6 14a4 4 0 0 1 8 0M10 4v2.5M4.2 7.2l1.5 1.5M15.8 7.2l-1.5 1.5",
};
export function AtmosphereIconSvg({ name, className = "h-4 w-4" }: { name: AtmosphereIcon; className?: string }) {
  return <svg aria-hidden="true" viewBox="0 0 20 20" className={className} fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"><path d={PATHS[name]} /></svg>;
}

// Compact property picker for the top bar. `value` is the selected RETRIEVAL property id; choosing an entry reports the preset id, and the
// caller sets the visual atmosphere and the property (two separate settings). The scenery is illustrative; the property limits answers.
export default function AtmosphereSelect({ value, onChange }: { value: string; onChange: (atmosphereId: string) => void }) {
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  const cur = ATMOSPHERES.find((a) => a.property === value) ?? getAtmosphere(null);
  useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => { if (!wrap.current?.contains(e.target as Node)) setOpen(false); };
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("mousedown", onDoc); document.addEventListener("keydown", onKey);
    return () => { document.removeEventListener("mousedown", onDoc); document.removeEventListener("keydown", onKey); };
  }, [open]);
  return (
    <div ref={wrap} className="relative min-w-0">
      <button type="button" aria-haspopup="true" aria-expanded={open} aria-label={`Property: ${cur.label}. Change property and scenery`} onClick={() => setOpen((v) => !v)}
        className="hp-press flex min-h-10 max-w-full items-center gap-2 rounded-full border border-[rgba(217,198,154,0.28)] bg-[rgba(6,26,20,0.45)] px-3.5 py-1.5 text-sm text-[var(--on-dark)] backdrop-blur-md hover:border-[rgba(217,198,154,0.5)] hover:bg-[rgba(6,26,20,0.6)]">
        <span className="text-[var(--sun)]"><AtmosphereIconSvg name={cur.icon} /></span>
        <span className="truncate" aria-hidden="true">{cur.short}</span>
        <span aria-hidden="true" className="text-xs opacity-70">▾</span>
      </button>
      {open && (
        <div role="group" aria-label="Property" className="hp-rise hp-glass-dark hp-popover absolute left-0 z-30 mt-2 w-[19rem] max-w-[calc(100vw-1.5rem)] rounded-2xl p-2 shadow-[0_24px_60px_-20px_rgba(0,0,0,0.85)]">
          <p className="px-2.5 pb-1.5 pt-1 text-[11px] font-semibold uppercase tracking-[0.18em] text-[var(--on-dark-low)]">Property</p>
          <ul>
            {ATMOSPHERES.map((a) => (
              <li key={a.id}>
                <button type="button" aria-pressed={a.property === value} onClick={() => { onChange(a.id); setOpen(false); }}
                  className={`hp-press flex w-full items-center gap-3 rounded-xl px-2.5 py-2 text-left text-sm ${a.property === value ? "bg-white/10" : "hover:bg-white/5"}`}>
                  <span aria-hidden="true" className="h-8 w-8 shrink-0 rounded-lg border border-white/15" style={{ background: `linear-gradient(180deg, ${a.sky[0]}, ${a.sky[1]} 55%, ${a.sky[2]})` }} />
                  <span className="min-w-0 flex-1"><span className="block truncate text-[var(--on-dark)]">{a.label}</span><span className="block truncate text-xs text-[var(--on-dark-mid)]">{a.mood}</span></span>
                  {a.property === value && <span aria-hidden="true" className="text-[var(--sun)]">✓</span>}
                </button>
              </li>
            ))}
          </ul>
          <p className="mt-1 border-t border-white/10 px-2.5 pb-1.5 pt-2.5 text-xs leading-snug text-[var(--on-dark-mid)]">Answers use this property&apos;s SOP sections plus sections shared by all properties. The scenery is illustrative, not live weather.</p>
        </div>
      )}
    </div>
  );
}
