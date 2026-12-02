import { buildSignOff, type SignOffKind } from "@/lib/shared/signoff";
import type { UiAnswer } from "@/lib/shared/types";

// "Needs sign-off" (B3): one restrained notice near the top of an answer, from verified structured fields only (lib/shared/signoff.ts).
const TAG: Record<SignOffKind, string> = { approval: "Approval", conflict: "Conflict", escalation: "Escalate" };

export default function SignOffNotice({ answer }: { answer: UiAnswer }) {
  const items = buildSignOff(answer);
  if (!items.length) return null;
  return (
    <section aria-label="Needs sign-off" data-testid="signoff"
      className="rounded-lg border border-[rgba(217,198,154,0.45)] border-l-[5px] border-l-[var(--brass-m)] bg-[rgba(6,26,20,0.62)] px-4 py-3 text-sm text-[var(--on-dark)] shadow-[0_14px_34px_-22px_rgba(0,0,0,0.9)] backdrop-blur-md">
      <h2 className="flex items-center gap-2 font-sans text-[11px] font-semibold uppercase tracking-[0.18em] text-[var(--sun)]">
        <svg aria-hidden="true" viewBox="0 0 20 20" className="h-4 w-4 shrink-0" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"><path d="M10 2.5l6 2.2v4.6c0 3.6-2.4 6.4-6 8-3.6-1.6-6-4.4-6-8V4.7l6-2.2z" /><path d="M7.4 10.1l1.9 1.9 3.3-3.6" /></svg>
        Needs sign-off
      </h2>
      <ul className="mt-2 space-y-2.5">
        {items.map((it, i) => (
          <li key={i} data-signoff-kind={it.kind} className="flex flex-col gap-1 sm:flex-row sm:items-baseline sm:gap-3">
            <span className="w-fit shrink-0 rounded border border-[rgba(217,198,154,0.5)] px-2 py-0.5 text-[11px] font-semibold uppercase tracking-[0.12em] text-[var(--sun)]">{TAG[it.kind]}</span>
            <span className="min-w-0 leading-relaxed"><strong className="font-semibold">{it.label}.</strong> {it.detail}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}
