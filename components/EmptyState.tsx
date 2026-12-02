"use client";

import SpotlightCard from "./react-bits/SpotlightCard";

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
    <div className="relative mx-auto max-w-3xl px-1 pb-8 pt-10 md:pt-16">
      <p className="hp-reveal text-xs font-semibold uppercase tracking-[0.28em] text-[var(--brass-m)]">Harbor &amp; Pine operations</p>
      <h2 className="hp-reveal mt-3 text-[clamp(2rem,5vw,3.25rem)] leading-[1.06] text-[var(--on-dark)]" style={{ animationDelay: "120ms" }}>What do you need to check?</h2>
      <p className="hp-reveal mt-4 max-w-xl text-[16px] leading-relaxed text-[var(--on-dark-mid)]" style={{ animationDelay: "240ms" }}>
        Answers come only from the Harbor &amp; Pine SOPs, with the exact source for every statement. Where two SOPs disagree, you see both.
      </p>
      <ul className="hp-rise mt-9 grid gap-3 sm:grid-cols-2" aria-label="Suggested questions" style={{ animationDelay: "380ms" }}>
        {SUGGESTED_QUESTIONS.map((q) => (
          <li key={q}>
            <SpotlightCard theme="dark" spotlightColor="#A8BE9A" intensity={0.16} spotlightSize={220} softness={0.8} borderGlow={0.5} flare={false}
              style={{ "--spotlight-card-surface": "#0E3024", "--spotlight-card-border": "rgba(168, 190, 154, 0.22)", "--spotlight-card-shadow": "none", padding: 0, borderRadius: "0.75rem" } as React.CSSProperties}>
              <button type="button" disabled={disabled} onClick={() => onPick(q)}
                className="flex w-full items-start gap-3 px-4 py-3.5 text-left text-sm leading-snug text-[var(--on-dark)] transition-colors hover:text-white disabled:opacity-50">
                <span aria-hidden="true" className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--brass-m)]" />{q}
              </button>
            </SpotlightCard>
          </li>
        ))}
      </ul>
    </div>
  );
}
