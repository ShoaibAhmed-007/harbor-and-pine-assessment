"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import ErrorNotice from "@/components/ErrorNotice";
import type { AdminDocumentDetail, CommitResult, PreviewResult } from "@/lib/shared/admin";
import { AdminApiError, adminApi } from "@/lib/ui/admin-api";
import PreviewView, { RejectionList } from "./PreviewView";

// In-browser editor: edit the latest Markdown, see a live parse preview (sections, keys, warnings, diff against the stored
// version), and save as a NEW version. The server re-validates everything; the previous version is kept (history, revert).
export default function EditorPanel({ docKey, onClose, onSaved }: { docKey: string; onClose: () => void; onSaved: () => void }) {
  const [detail, setDetail] = useState<AdminDocumentDetail | null>(null);
  const [text, setText] = useState("");
  const [loadError, setLoadError] = useState<string | null>(null);
  const [preview, setPreview] = useState<PreviewResult | null>(null);
  const [saveError, setSaveError] = useState<{ message: string; retryAfter?: number; rejections: PreviewResult["rejections"]; n: number } | null>(null);
  const [saved, setSaved] = useState<CommitResult | null>(null);
  const [busy, setBusy] = useState(false);
  const seq = useRef(0);

  const load = useCallback(() => {
    adminApi.document(docKey).then((d) => { setDetail(d); setText(d.raw_markdown); setLoadError(null); })
      .catch((e) => setLoadError(e instanceof AdminApiError ? e.message : "Could not load the document."));
  }, [docKey]);
  useEffect(() => { load(); }, [load]);

  // Debounced, read-only preview. A newer keystroke cancels the pending one and ignores a stale response.
  useEffect(() => {
    if (!detail) return;
    let live = true;
    const t = setTimeout(() => {
      adminApi.previewEditor(detail.doc_key, detail.source_filename, text)
        .then((p) => { if (live) { setPreview(p); setSaveError(null); } })
        .catch((e) => { if (live) setSaveError({ message: e instanceof AdminApiError ? e.message : "Preview failed.", rejections: [], n: ++seq.current }); });
    }, 400);
    return () => { live = false; clearTimeout(t); };
  }, [text, detail]);

  const doc0 = preview?.documents[0];
  const canSave = Boolean(preview?.can_commit && preview.token && doc0 && doc0.change !== "unchanged") && !busy;
  const save = async () => {
    if (!detail || !preview?.token) return;
    setBusy(true); setSaveError(null);
    try {
      setSaved(await adminApi.commitEditor(detail.doc_key, detail.source_filename, text, preview.token));
      setPreview(null); load(); onSaved();
    } catch (e) {
      setSaveError({ message: e instanceof AdminApiError ? e.message : "Something went wrong. Please try again.",
        retryAfter: e instanceof AdminApiError ? e.retryAfter : undefined, rejections: e instanceof AdminApiError ? e.rejections : [], n: ++seq.current });
    } finally { setBusy(false); }
  };

  if (loadError) return <ErrorNotice message={loadError} onRetry={load} />;
  if (!detail) return <p role="status" className="text-sm">Loading {docKey}…</p>;
  const status = detail.status === "deleted" ? "deleted; saving will add it back as a new version" : detail.status;
  return (
    <section aria-label={`Edit ${detail.doc_key}`} className="space-y-3 rounded border border-slate-300 bg-white p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-base font-semibold">Edit {detail.doc_key}: {detail.title}</h3>
        <button type="button" onClick={onClose} className="min-h-9 rounded border border-slate-400 px-3 py-1 text-sm hover:bg-slate-100 focus-visible:outline-2 focus-visible:outline-[var(--navy)]">Close editor</button>
      </div>
      <p className="text-xs text-slate-700">Current version {detail.latest_version} ({status}). Saving creates version {detail.latest_version + 1}; earlier versions are kept.</p>
      <label htmlFor="editor-text" className="block text-sm font-medium">Markdown for {detail.doc_key}</label>
      <textarea id="editor-text" value={text} onChange={(e) => { setText(e.target.value); setSaved(null); }} spellCheck={false} rows={18}
        className="w-full rounded border border-slate-400 p-2 font-mono text-xs" />
      <div className="flex flex-wrap gap-2">
        <button type="button" onClick={() => void save()} disabled={!canSave}
          className="min-h-10 rounded bg-[var(--pine)] px-4 py-2 text-sm font-semibold text-white disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--pine)]">
          {busy ? "Saving…" : "Save as new version"}
        </button>
        <button type="button" onClick={() => { setText(detail.raw_markdown); setSaved(null); }} disabled={text === detail.raw_markdown}
          className="min-h-10 rounded border border-slate-400 px-4 py-2 text-sm disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-[var(--navy)]">
          Reset to saved text
        </button>
      </div>
      {doc0?.change === "unchanged" && <p className="text-sm" role="status">No changes to save.</p>}
      {saveError && (saveError.rejections.length ? <RejectionList rejections={saveError.rejections} /> : <ErrorNotice key={saveError.n} message={saveError.message} retryAfter={saveError.retryAfter} />)}
      {preview && <PreviewView preview={preview} />}
      {saved && (
        <p role="status" className="rounded border-l-4 border-green-700 bg-green-50 p-3 text-sm text-green-950" data-testid="saved">
          Saved as a new version. Sections embedded: {saved.embedded}; reused: {saved.reused}.
        </p>
      )}
    </section>
  );
}
