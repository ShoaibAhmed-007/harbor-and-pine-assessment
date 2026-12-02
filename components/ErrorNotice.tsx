"use client";

import { useEffect, useState } from "react";
import { rateLimitMessage } from "@/lib/shared/strings";

// Infrastructure and request errors. Red and role="alert": visually and semantically distinct from an abstention (amber
// panel inside an answer), so a failure is never mistaken for "the SOPs do not cover this".
export default function ErrorNotice({ message, onRetry, retryAfter, retryLabel = "Try again" }: {
  message: string; onRetry?: () => void; retryAfter?: number; retryLabel?: string;
}) {
  const [left, setLeft] = useState(retryAfter ?? 0);
  // The parent re-mounts this component (key) for each new notice, so `left` starts from the prop and only counts down here.
  useEffect(() => {
    if (!retryAfter) return;
    const t = setInterval(() => setLeft((n) => (n <= 1 ? (clearInterval(t), 0) : n - 1)), 1000);
    return () => clearInterval(t);
  }, [retryAfter]);
  const waiting = left > 0;
  return (
    <div role="alert" className="hp-rise rounded-lg border border-[#C97B63]/50 border-l-4 border-l-[#C97B63] bg-[#2B1D18] px-5 py-4 text-sm text-[#F6E3DA]" data-testid="error-notice">
      <p className="font-medium">{retryAfter ? rateLimitMessage(left || 0).replace(" Try again in 0 seconds.", " You can try again now.") : message}</p>
      {onRetry && (
        <button type="button" onClick={onRetry} disabled={waiting}
          className="mt-3 min-h-9 rounded-md border border-[#E3B9A8] px-4 py-1 text-xs font-semibold text-[#F6E3DA] transition-colors hover:bg-[#3A2720] disabled:cursor-not-allowed disabled:border-[#E3B9A8]/40 disabled:text-[#E3C7BA]">
          {waiting ? `${retryLabel} (${left}s)` : retryLabel}
        </button>
      )}
    </div>
  );
}
