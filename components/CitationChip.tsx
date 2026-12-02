"use client";

import { chipLabel } from "@/lib/shared/chip";

// Inline citation chip (SOP 02 · §4.1). A button, so it is keyboard reachable; activating it opens the matching source card.
export default function CitationChip({ sectionKey, sectionId, onOpen }: { sectionKey: string; sectionId: string; onOpen: (sectionId: string) => void }) {
  const label = chipLabel(sectionKey);
  return (
    <button type="button" onClick={() => onOpen(sectionId)} aria-label={`Source ${label}. Show source card`}
      className="mx-0.5 inline-flex min-h-7 items-center rounded-full border border-[var(--pine)] bg-emerald-50 px-2.5 py-0.5 text-xs font-medium text-[var(--pine)] hover:bg-emerald-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--navy)]">
      {label}
    </button>
  );
}
