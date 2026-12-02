"use client";

import { useCallback, useEffect, useState } from "react";
import ErrorNotice from "@/components/ErrorNotice";
import { CALL_LOG_LIMIT, type AdminCallRow } from "@/lib/shared/admin";
import { AdminApiError, adminApi } from "@/lib/ui/admin-api";
import { fmtTime } from "./DocumentsPanel";

// The last 100 model and embedding calls (SPEC A10 "Logging", M4 task 2). Read-only. The server sends only sanitized retrieval
// metadata; this component renders typed fields only and never anything else from the response.
const n = (v: number | null, digits = 3) => (v === null ? "—" : Number.isInteger(v) ? String(v) : v.toFixed(digits));

function Details({ call }: { call: AdminCallRow }) {
  const r = call.retrieval;
  if (!r) return <p className="text-xs">No retrieval metadata for this call.</p>;
  const drops = Object.entries(r.drops);
  return (
    <div className="space-y-2 text-xs">
      <p>
        Status {r.status ?? "—"}; question fallback {r.ask_fallback === null ? "—" : r.ask_fallback ? "yes" : "no"}; tier 2 reason {r.tier2_reason ?? "none"}.
      </p>
      {r.gate && (
        <p>
          Gate: {r.gate.low_confidence ? "low confidence (abstained)" : "passed"}; top cosine {n(r.gate.top_cosine)}; max lex_cov {n(r.gate.max_lex_cov)};
          thresholds min_sim {n(r.gate.min_sim)} and abstain_max_lex_cov {n(r.gate.abstain_max_lex_cov)}.
        </p>
      )}
      {drops.length > 0 && <p>Verification drops: {drops.map(([k, v]) => `${k} ×${v}`).join(", ")}.</p>}
      {r.results.length > 0 && (
        <table className="w-full border-collapse text-left">
          <caption className="sr-only">Retrieved sections for this call</caption>
          <thead className="bg-slate-100"><tr>{["Section", "RRF", "Vector rank", "Keyword rank", "Cosine", "lex_cov", "Via xref"].map((h) => <th key={h} scope="col" className="px-2 py-1">{h}</th>)}</tr></thead>
          <tbody>
            {r.results.map((x) => (
              <tr key={x.section_key} className="border-t border-slate-200">
                <th scope="row" className="px-2 py-1 font-mono font-normal">{x.section_key}</th>
                <td className="px-2 py-1">{n(x.rrf, 4)}</td><td className="px-2 py-1">{n(x.vec_rank)}</td><td className="px-2 py-1">{n(x.fts_rank)}</td>
                <td className="px-2 py-1">{n(x.cosine)}</td><td className="px-2 py-1">{n(x.lex_cov)}</td><td className="px-2 py-1">{x.via_xref ? "yes" : "no"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}

export default function CallsPanel() {
  const [calls, setCalls] = useState<AdminCallRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(() => {
    adminApi.calls().then((c) => { setCalls(c); setError(null); }).catch((e) => setError(e instanceof AdminApiError ? e.message : "Could not load the call log."));
  }, []);
  useEffect(() => { load(); }, [load]);
  if (error) return <ErrorNotice message={error} onRetry={load} />;
  if (!calls) return <p role="status" className="text-sm">Loading the call log…</p>;
  if (!calls.length) return <p className="text-sm">No model or embedding calls have been logged yet.</p>;
  return (
    <div className="space-y-2">
      <p className="text-xs text-slate-700">The last {Math.min(calls.length, CALL_LOG_LIMIT)} calls, newest first. Tokens, latency and retrieval metadata only; no questions or answers are stored here.</p>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[52rem] border-collapse text-left text-sm">
          <caption className="sr-only">Most recent model and embedding calls</caption>
          <thead className="bg-slate-100 text-xs uppercase tracking-wide">
            <tr>{["When", "User", "Purpose", "Tier", "Model", "Tokens in", "Tokens out", "Latency", "Details"].map((h) => <th key={h} scope="col" className="px-2 py-2">{h}</th>)}</tr>
          </thead>
          <tbody>
            {calls.map((c) => (
              <tr key={c.id} className="border-t border-slate-200 align-top">
                <th scope="row" className="px-2 py-2 whitespace-nowrap font-normal">{fmtTime(c.created_at)}</th>
                <td className="px-2 py-2 font-mono text-xs">{c.user_ref ?? "—"}</td><td className="px-2 py-2">{c.purpose}</td><td className="px-2 py-2">{c.tier ?? "—"}</td>
                <td className="px-2 py-2">{c.model}</td><td className="px-2 py-2">{c.prompt_tokens ?? "—"}</td><td className="px-2 py-2">{c.completion_tokens ?? "—"}</td>
                <td className="px-2 py-2 whitespace-nowrap">{c.latency_ms === null ? "—" : `${c.latency_ms} ms`}</td>
                <td className="px-2 py-2">{c.retrieval ? <details><summary className="cursor-pointer text-xs" aria-label={`Retrieval details for the ${c.purpose} call at ${fmtTime(c.created_at)}`}>View</summary><Details call={c} /></details> : "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
