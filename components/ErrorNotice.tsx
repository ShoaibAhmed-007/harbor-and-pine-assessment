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
    <div role="alert" className="rounded border-l-4 border-red-700 bg-red-50 p-3 text-sm text-red-950" data-testid="error-notice">
      <p className="font-medium">{retryAfter ? rateLimitMessage(left || 0).replace(" Try again in 0 seconds.", " You can try again now.") : message}</p>
      {onRetry && (
        <button type="button" onClick={onRetry} disabled={waiting}
          className="mt-2 min-h-9 rounded border border-red-800 bg-white px-3 py-1 text-xs font-semibold text-red-900 hover:bg-red-100 disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2">
          {waiting ? `${retryLabel} (${left}s)` : retryLabel}
        </button>
      )}
    </div>
  );
}
