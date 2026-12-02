"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import ErrorNotice from "@/components/ErrorNotice";
import type { AdminDocumentDetail, AdminDocumentRow } from "@/lib/shared/admin";
import { AdminApiError, adminApi } from "@/lib/ui/admin-api";

export const fmtTime = (iso: string) => `${iso.slice(0, 16).replace("T", " ")} UTC`;
const STATUS: Record<AdminDocumentRow["status"], string> = { active: "bg-green-100 text-green-900", superseded: "bg-slate-200 text-slate-900", deleted: "bg-red-100 text-red-900" };

// Documents table (latest version per SOP), version history, and explicit soft delete with a typed confirmation.
export default function DocumentsPanel({ refreshKey, onEdit, onChanged }: { refreshKey: number; onEdit: (key: string) => void; onChanged: () => void }) {
  const [docs, setDocs] = useState<AdminDocumentRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [versionsOf, setVersionsOf] = useState<AdminDocumentDetail | null>(null);
  const [deleting, setDeleting] = useState<string | null>(null);
  const [confirm, setConfirm] = useState("");
  const [notice, setNotice] = useState<string | null>(null);
  const seq = useRef(0);
  const [actionError, setActionError] = useState<{ message: string; retryAfter?: number; n: number } | null>(null);

  const load = useCallback(() => {
    adminApi.documents().then((d) => { setDocs(d); setError(null); })
      .catch((e) => setError(e instanceof AdminApiError ? e.message : "Could not load documents."));
  }, []);
  useEffect(() => { load(); }, [load, refreshKey]);

  const showVersions = async (key: string) => {
    if (versionsOf?.doc_key === key) { setVersionsOf(null); return; }
    setActionError(null);
    try { setVersionsOf(await adminApi.document(key)); }
    catch (e) { setActionError({ message: e instanceof AdminApiError ? e.message : "Could not load versions.", n: ++seq.current }); }
  };
  const remove = async (key: string) => {
    setActionError(null); setNotice(null);
    try {
      await adminApi.deleteDocument(key);
      setDeleting(null); setConfirm(""); setVersionsOf(null);
      setNotice(`${key} was soft-deleted. Its history is kept and it can be added back by uploading it again.`);
      onChanged();
    } catch (e) {
      setActionError({ message: e instanceof AdminApiError ? e.message : "Something went wrong. Please try again.", retryAfter: e instanceof AdminApiError ? e.retryAfter : undefined, n: ++seq.current });
    }
  };

  if (error) return <ErrorNotice message={error} onRetry={load} />;
  if (!docs) return <p role="status" className="text-sm">Loading documents…</p>;
  return (
    <div className="space-y-3">
      {notice && <p role="status" className="rounded border-l-4 border-green-700 bg-green-50 p-3 text-sm text-green-950">{notice}</p>}
      {actionError && <ErrorNotice key={actionError.n} message={actionError.message} retryAfter={actionError.retryAfter} />}
      {docs.length === 0 ? <p className="text-sm">No documents yet. Upload SOP files to get started.</p> : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[56rem] border-collapse text-left text-sm">
            <caption className="sr-only">SOP documents (latest version of each)</caption>
            <thead className="bg-slate-100 text-xs uppercase tracking-wide">
              <tr>{["SOP", "Title", "Owner", "Last reviewed", "Version", "Sections", "Status", "Updated", "Actions"].map((h) => <th key={h} scope="col" className="px-2 py-2">{h}</th>)}</tr>
            </thead>
            <tbody>
              {docs.map((d) => (
                <tr key={d.doc_key} className="border-t border-slate-200 align-top">
                  <th scope="row" className="px-2 py-2 font-mono">{d.doc_key}</th>
                  <td className="px-2 py-2">{d.title}</td>
                  <td className="px-2 py-2">{d.owner ?? "—"}</td>
                  <td className="px-2 py-2">{d.last_reviewed ?? "—"}</td>
                  <td className="px-2 py-2">{d.version}</td>
                  <td className="px-2 py-2">{d.section_count}</td>
                  <td className="px-2 py-2"><span className={`rounded px-2 py-0.5 text-xs font-semibold ${STATUS[d.status]}`}>{d.status}</span></td>
                  <td className="px-2 py-2 whitespace-nowrap">{fmtTime(d.updated_at)}</td>
                  <td className="px-2 py-2">
                    <div className="flex flex-wrap gap-1">
                      <button type="button" onClick={() => void showVersions(d.doc_key)} aria-expanded={versionsOf?.doc_key === d.doc_key} aria-label={`Versions of ${d.doc_key}`}
                        className="min-h-9 rounded border border-slate-400 px-2 py-1 text-xs hover:bg-slate-100 focus-visible:outline-2 focus-visible:outline-[var(--navy)]">Versions</button>
                      <button type="button" onClick={() => onEdit(d.doc_key)} aria-label={`Edit ${d.doc_key}`}
                        className="min-h-9 rounded border border-slate-400 px-2 py-1 text-xs hover:bg-slate-100 focus-visible:outline-2 focus-visible:outline-[var(--navy)]">Edit</button>
                      {d.status === "active" && (
                        <button type="button" onClick={() => { setDeleting(d.doc_key); setConfirm(""); }} aria-label={`Delete ${d.doc_key}`}
                          className="min-h-9 rounded border border-red-700 px-2 py-1 text-xs text-red-900 hover:bg-red-50 focus-visible:outline-2 focus-visible:outline-red-800">Delete</button>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {deleting && (
        <form onSubmit={(e) => { e.preventDefault(); if (confirm === deleting) void remove(deleting); }} className="space-y-2 rounded border border-red-300 bg-red-50 p-3 text-sm" aria-label={`Confirm deleting ${deleting}`}>
          <p><strong>Soft-delete {deleting}?</strong> The document stops being used for answers. Its versions and sections are kept, so earlier answers still open (tagged removed). You can add it back by uploading it again.</p>
          <label htmlFor="confirm-delete" className="block font-medium">Type {deleting} to confirm</label>
          <input id="confirm-delete" value={confirm} onChange={(e) => setConfirm(e.target.value)} autoComplete="off" className="w-48 rounded border border-slate-400 px-2 py-1" />
          <div className="flex gap-2">
            <button type="submit" disabled={confirm !== deleting} className="min-h-9 rounded bg-red-800 px-3 py-1 text-xs font-semibold text-white disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-red-900">Delete {deleting}</button>
            <button type="button" onClick={() => { setDeleting(null); setConfirm(""); }} className="min-h-9 rounded border border-slate-400 bg-white px-3 py-1 text-xs focus-visible:outline-2 focus-visible:outline-[var(--navy)]">Cancel</button>
          </div>
        </form>
      )}
      {versionsOf && (
        <section aria-label={`Version history of ${versionsOf.doc_key}`} className="rounded border border-slate-300 bg-white p-3">
          <h3 className="text-sm font-semibold">Version history: {versionsOf.doc_key}</h3>
          <div className="overflow-x-auto">
            <table className="mt-1 w-full min-w-[40rem] border-collapse text-left text-xs">
              <caption className="sr-only">Versions of {versionsOf.doc_key}</caption>
              <thead className="bg-slate-100"><tr>{["Version", "Status", "Sections", "Created", "By", "File", "Superseded or deleted"].map((h) => <th key={h} scope="col" className="px-2 py-1">{h}</th>)}</tr></thead>
              <tbody>
                {versionsOf.versions.map((v) => (
                  <tr key={v.id} className="border-t border-slate-200">
                    <th scope="row" className="px-2 py-1">{v.version}</th>
                    <td className="px-2 py-1">{v.status}</td><td className="px-2 py-1">{v.section_count}</td>
                    <td className="px-2 py-1 whitespace-nowrap">{fmtTime(v.created_at)}</td><td className="px-2 py-1">{v.created_by_email ?? "—"}</td>
                    <td className="px-2 py-1">{v.source_filename ?? "—"}</td><td className="px-2 py-1 whitespace-nowrap">{v.superseded_at ? fmtTime(v.superseded_at) : "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </div>
  );
}
