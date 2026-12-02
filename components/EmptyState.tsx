"use client";

// Static suggested questions in operations language (A11). They are only questions; they assert no SOP facts.
export const SUGGESTED_QUESTIONS = [
  "What does standard early check-in cost and when is it available?",
  "Which properties allow pets, and what do pet bookings require?",
  "A guest says the Wi-Fi is down. What should I do?",
  "What can be deducted from a damage deposit?",
  "A guest reports a neighbor playing loud music at night. What do I tell them?",
];

export default function EmptyState({ onPick, disabled }: { onPick: (q: string) => void; disabled: boolean }) {
  return (
    <div className="mx-auto max-w-2xl p-4">
      <h2 className="text-xl font-semibold text-[var(--navy)]">What do you need to check?</h2>
      <p className="mt-1 text-sm text-slate-700">Answers come only from the Harbor &amp; Pine SOPs, with the exact source for every statement.</p>
      <ul className="mt-4 grid gap-2 sm:grid-cols-2" aria-label="Suggested questions">
        {SUGGESTED_QUESTIONS.map((q) => (
          <li key={q}>
            <button type="button" disabled={disabled} onClick={() => onPick(q)}
              className="w-full rounded border border-slate-300 bg-white px-3 py-2 text-left text-sm text-slate-900 hover:border-[var(--pine)] hover:bg-emerald-50 disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-[var(--navy)]">
              {q}
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
