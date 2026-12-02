"use client";

import { chipLabel } from "@/lib/shared/chip";

// Inline citation chip (SOP 02 · §4.1). A button, so it is keyboard reachable; activating it opens the matching source card.
export default function CitationChip({ sectionKey, sectionId, onOpen }: { sectionKey: string; sectionId: string; onOpen: (sectionId: string) => void }) {
  const label = chipLabel(sectionKey);
  return (
    <button type="button" onClick={() => onOpen(sectionId)} aria-label={`Source ${label}. Show source card`}
      className="mx-0.5 inline-flex min-h-7 items-center rounded-md border border-[var(--moss)]/70 bg-[#DDE6D0] px-2 py-0.5 text-xs font-semibold text-[var(--rf-2)] transition-colors hover:bg-[var(--leaf)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--rf-3)]">
      {label}
    </button>
  );
}
