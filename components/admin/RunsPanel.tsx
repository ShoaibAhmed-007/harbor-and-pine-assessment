"use client";

import { useCallback, useEffect, useState } from "react";
import ErrorNotice from "@/components/ErrorNotice";
import type { AdminRunRow } from "@/lib/shared/admin";
import { AdminApiError, adminApi } from "@/lib/ui/admin-api";
import { fmtTime } from "./DocumentsPanel";

// Ingestion run history (most recent 50): who, when, source, and what changed.
export default function RunsPanel({ refreshKey }: { refreshKey: number }) {
  const [runs, setRuns] = useState<AdminRunRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(() => {
    adminApi.runs().then((r) => { setRuns(r); setError(null); }).catch((e) => setError(e instanceof AdminApiError ? e.message : "Could not load ingestion runs."));
  }, []);
  useEffect(() => { load(); }, [load, refreshKey]);
  if (error) return <ErrorNotice message={error} onRetry={load} />;
  if (!runs) return <p role="status" className="text-sm">Loading ingestion runs…</p>;
  if (!runs.length) return <p className="text-sm">No ingestion runs recorded yet.</p>;
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[48rem] border-collapse text-left text-sm">
        <caption className="sr-only">Most recent ingestion runs</caption>
        <thead className="bg-slate-100 text-xs uppercase tracking-wide">
          <tr>{["When", "Source", "Result", "By", "Added", "Changed", "Removed", "Unchanged", "Embedded", "Reused", "Warnings"].map((h) => <th key={h} scope="col" className="px-2 py-2">{h}</th>)}</tr>
        </thead>
        <tbody>
          {runs.map((r) => (
            <tr key={r.id} className="border-t border-slate-200 align-top">
              <th scope="row" className="px-2 py-2 whitespace-nowrap font-normal">{fmtTime(r.created_at)}</th>
              <td className="px-2 py-2">{r.source}</td><td className="px-2 py-2">{r.status.replace("_", " ")}</td><td className="px-2 py-2">{r.admin_email ?? "—"}</td>
              <td className="px-2 py-2">{r.added}</td><td className="px-2 py-2">{r.changed}</td><td className="px-2 py-2">{r.removed}</td>
              <td className="px-2 py-2">{r.unchanged.length}</td><td className="px-2 py-2">{r.embedded}</td><td className="px-2 py-2">{r.reused}</td>
              <td className="px-2 py-2">{r.warnings.length ? <details><summary>{r.warnings.length}</summary><ul className="list-disc pl-4 text-xs">{r.warnings.map((w, i) => <li key={i}>{w}</li>)}</ul></details> : 0}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
