"use client";

import { useRef, useState } from "react";
import ErrorNotice from "@/components/ErrorNotice";
import { UPLOAD_LIMITS, type CommitResult, type PreviewResult } from "@/lib/shared/admin";
import { AdminApiError, adminApi } from "@/lib/ui/admin-api";
import PreviewView, { RejectionList } from "./PreviewView";

// Multi-file upload: choose files -> Preview (read-only) -> Apply. Nothing changes until Apply, and a batch with any
// problem changes nothing at all.
const kb = (n: number) => `${Math.max(1, Math.round(n / 1024))} KB`;

export default function UploadPanel({ onCommitted }: { onCommitted: () => void }) {
  const input = useRef<HTMLInputElement>(null);
  const [files, setFiles] = useState<File[]>([]);
  const [preview, setPreview] = useState<PreviewResult | null>(null);
  const [result, setResult] = useState<CommitResult | null>(null);
  const [error, setError] = useState<{ message: string; retryAfter?: number; rejections: PreviewResult["rejections"]; n: number } | null>(null);
  const [busy, setBusy] = useState<null | "preview" | "commit">(null);
  const seq = useRef(0);
  const total = files.reduce((n, f) => n + f.size, 0);

  const fail = (e: unknown) => setError({ message: e instanceof AdminApiError ? e.message : "Something went wrong. Please try again.",
    retryAfter: e instanceof AdminApiError ? e.retryAfter : undefined, rejections: e instanceof AdminApiError ? e.rejections : [], n: ++seq.current });

  const choose = (list: FileList | null) => {
    setFiles(list ? Array.from(list) : []); setPreview(null); setResult(null); setError(null);
  };
  const runPreview = async () => {
    setError(null); setResult(null);
    if (total > UPLOAD_LIMITS.maxTotalBytes) {
      setError({ message: `The files total ${kb(total)}; the limit is ${kb(UPLOAD_LIMITS.maxTotalBytes)} per upload.`, rejections: [], n: ++seq.current }); return;
    }
    setBusy("preview");
    try { setPreview(await adminApi.previewFiles(files)); } catch (e) { setPreview(null); fail(e); } finally { setBusy(null); }
  };
  const apply = async () => {
    if (!preview?.token) return;
    setError(null); setBusy("commit");
    try {
      setResult(await adminApi.commitFiles(files, preview.token));
      setPreview(null); setFiles([]); if (input.current) input.current.value = "";
      onCommitted();
    } catch (e) { fail(e); } finally { setBusy(null); }
  };
  const canApply = Boolean(preview?.can_commit && preview.token && preview.counts.added + preview.counts.changed > 0) && busy === null;

  return (
    <div className="space-y-4">
      <p className="text-sm text-slate-700">
        Upload one or more Markdown (.md) SOP files, up to {kb(UPLOAD_LIMITS.maxFileBytes)} each and {kb(UPLOAD_LIMITS.maxTotalBytes)} in total.
        The document key and title come from the file&apos;s content. You will see a preview first; nothing changes until you apply it.
      </p>
      <div>
        <label htmlFor="sop-files" className="block text-sm font-medium">SOP Markdown files</label>
        <input id="sop-files" ref={input} type="file" multiple accept=".md,text/markdown" onChange={(e) => choose(e.target.files)}
          className="mt-1 block w-full max-w-md text-sm" />
      </div>
      {files.length > 0 && (
        <ul className="text-sm" aria-label="Selected files">
          {files.map((f, i) => <li key={`${f.name}-${i}`}>{f.name} ({kb(f.size)})</li>)}
        </ul>
      )}
      <div className="flex flex-wrap gap-2">
        <button type="button" onClick={() => void runPreview()} disabled={!files.length || busy !== null}
          className="min-h-10 rounded bg-[var(--navy)] px-4 py-2 text-sm font-semibold text-white disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--navy)]">
          {busy === "preview" ? "Checking…" : "Preview changes"}
        </button>
        <button type="button" onClick={() => void apply()} disabled={!canApply}
          className="min-h-10 rounded bg-[var(--pine)] px-4 py-2 text-sm font-semibold text-white disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--pine)]">
          {busy === "commit" ? "Applying…" : "Apply changes"}
        </button>
      </div>
      {error && (error.rejections.length
        ? <RejectionList rejections={error.rejections} />
        : <ErrorNotice key={error.n} message={error.message} retryAfter={error.retryAfter} />)}
      {preview && <PreviewView preview={preview} />}
      {result && (
        <div role="status" className="rounded border-l-4 border-green-700 bg-green-50 p-3 text-sm text-green-950" data-testid="commit-result">
          <p className="font-medium">Applied: {result.added.length} added, {result.changed.length} changed, {result.unchanged.length} unchanged.</p>
          <p className="text-xs">Sections embedded: {result.embedded}; reused: {result.reused}.{result.run_id ? ` Ingestion run ${result.run_id}.` : ""}</p>
        </div>
      )}
    </div>
  );
}
