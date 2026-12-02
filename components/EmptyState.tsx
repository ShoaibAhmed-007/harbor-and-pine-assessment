"use client";

// Static suggested questions in operations language (A11). They are only questions; they assert no SOP facts.
export const SUGGESTED_QUESTIONS = [
  "What does standard early check-in cost and when is it available?",
  "Which properties allow pets, and what do pet bookings require?",
  "A guest says the Wi-Fi is down. What should I do?",
  "What can be deducted from a damage deposit?",
  "A guest reports a neighbor playing loud music at night. What do I tell them?",
];

const HEADING = "What do you need to check?";

export default function EmptyState({ onPick, disabled }: { onPick: (q: string) => void; disabled: boolean }) {
  return (
    <div className="relative mx-auto max-w-3xl px-1 pb-6 pt-[3vh] sm:pt-[8vh] md:pt-[12vh]">
      <p className="hp-reveal flex items-center gap-3 text-[11px] font-semibold uppercase tracking-[0.3em] text-[var(--sun)]">
        <span aria-hidden="true" className="h-px w-8 bg-[var(--brass-m)]" />Harbor &amp; Pine operations
      </p>
      <h2 className="mt-4 text-[clamp(1.75rem,3.8vw,2.6rem)] leading-[1.1] text-[var(--on-dark)] [text-shadow:0_2px_24px_rgba(0,0,0,0.45)]">
        {HEADING.split(" ").map((w, i) => <span key={i}><span className="hp-welcome-word" style={{ animationDelay: `${160 + i * 90}ms` }}>{w}</span>{" "}</span>)}
      </h2>
      <p className="hp-reveal mt-4 max-w-lg text-[15.5px] leading-relaxed text-[var(--on-dark-mid)] [text-shadow:0_1px_12px_rgba(0,0,0,0.5)]" style={{ animationDelay: "560ms" }}>
        Answers come only from the Harbor &amp; Pine SOPs, with the exact source for every statement. Where two SOPs disagree, you see both.
      </p>
      <ul className="mt-6 flex flex-wrap gap-2.5 sm:mt-8" aria-label="Suggested questions">
        {SUGGESTED_QUESTIONS.map((q, i) => (
          <li key={q} className="hp-reveal max-w-full" style={{ animationDelay: `${760 + i * 110}ms` }}>
            <div className="hp-float" style={{ animationDuration: `${8 + (i % 3) * 1.7}s`, animationDelay: `${-i * 1.9}s` }}>
              <button type="button" disabled={disabled} onClick={() => onPick(q)}
                className="hp-press hp-chip block max-w-[26rem] rounded-2xl px-4 py-3 text-left text-sm leading-snug text-[var(--on-dark)] hover:text-white disabled:opacity-50">{q}</button>
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}
