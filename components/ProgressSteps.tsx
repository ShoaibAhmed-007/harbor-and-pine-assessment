"use client";

import { useEffect, useState } from "react";

// A3: no streaming, so the UI shows progress steps while ONE request completes. The steps advance on a timer; they are
// not signals from the server (a single request returns only after verification).
export const PROGRESS_STEPS = ["Searching SOPs", "Verifying citations"] as const;
export const STEP_ADVANCE_MS = 2500;

export default function ProgressSteps() {
  const [step, setStep] = useState(0);
  useEffect(() => { const t = setTimeout(() => setStep(1), STEP_ADVANCE_MS); return () => clearTimeout(t); }, []);
  return (
    <div role="status" aria-live="polite" className="rounded border border-slate-300 bg-white p-3 text-sm text-slate-800" data-testid="progress">
      <ol className="space-y-1">
        {PROGRESS_STEPS.map((label, i) => (
          <li key={label} aria-current={i === step ? "step" : undefined} className={i === step ? "font-semibold text-[var(--navy)]" : i < step ? "text-slate-500" : "text-slate-400"}>
            <span aria-hidden="true">{i < step ? "✓ " : i === step ? "● " : "○ "}</span>{label}{i === step ? "…" : ""}
          </li>
        ))}
      </ol>
    </div>
  );
}
