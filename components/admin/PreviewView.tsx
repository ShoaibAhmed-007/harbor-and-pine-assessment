"use client";

import type { PreviewDocument, PreviewResult } from "@/lib/shared/admin";

// Renders a preview: rejections (red), then each document with its change, warnings, sections and section-level diff.
const BADGE: Record<PreviewDocument["change"], string> = {
  added: "bg-green-100 text-green-900", changed: "bg-amber-100 text-amber-950", unchanged: "bg-slate-200 text-slate-900",
};

export function RejectionList({ rejections }: { rejections: PreviewResult["rejections"] }) {
  if (!rejections.length) return null;
  return (
    <div role="alert" className="rounded border-l-4 border-red-700 bg-red-50 p-3 text-sm text-red-950" data-testid="rejections">
      <p className="font-medium">Nothing was changed. Fix these problems and try again:</p>
      <ul className="mt-1 list-disc pl-5">
        {rejections.map((r, i) => <li key={`${r.filename}-${i}`}><strong>{r.filename}</strong>: {r.message}</li>)}
      </ul>
    </div>
  );
}

function DiffList({ label, keys }: { label: string; keys: string[] }) {
  if (!keys.length) return null;
  return <p className="text-xs"><span className="font-semibold">{label}:</span> {keys.join(", ")}</p>;
}

export default function PreviewView({ preview, showSections = true }: { preview: PreviewResult; showSections?: boolean }) {
  return (
    <div className="space-y-3" data-testid="preview">
      <RejectionList rejections={preview.rejections} />
      {preview.documents.length > 0 && (
        <p className="text-sm" aria-live="polite">
          {preview.counts.added} added, {preview.counts.changed} changed, {preview.counts.unchanged} unchanged.
          {preview.documents.length > 0 && preview.counts.added + preview.counts.changed === 0 && " There is nothing to apply."}
        </p>
      )}
      {preview.documents.map((d) => (
        <section key={d.doc_key} aria-label={`${d.doc_key} ${d.change}`} className="rounded border border-slate-300 bg-white p-3 text-sm">
          <h3 className="font-semibold">
            {d.doc_key}: {d.title}{" "}
            <span className={`ml-1 rounded px-2 py-0.5 text-xs font-semibold ${BADGE[d.change]}`}>{d.change}</span>
          </h3>
          <p className="text-xs text-slate-700">
            File {d.filename}; {d.section_count} sections; owner {d.owner ?? "not set"}; last reviewed {d.last_reviewed ?? "not set"}
            {d.previous_version !== null && `; current version ${d.previous_version}`}
          </p>
          {d.warnings.length > 0 && (
            <ul className="mt-1 list-disc pl-5 text-xs text-amber-900" aria-label={`Warnings for ${d.doc_key}`}>
              {d.warnings.map((w, i) => <li key={i}>{w}</li>)}
            </ul>
          )}
          {d.section_diff && (
            <div className="mt-1" aria-label={`Section changes for ${d.doc_key}`}>
              <DiffList label="Sections added" keys={d.section_diff.added} />
              <DiffList label="Sections changed" keys={d.section_diff.changed} />
              <DiffList label="Sections removed" keys={d.section_diff.removed} />
              {!d.section_diff.added.length && !d.section_diff.changed.length && !d.section_diff.removed.length && (
                <p className="text-xs">No section text differs from the previous version.</p>
              )}
            </div>
          )}
          {showSections && (
            <details className="mt-1">
              <summary className="cursor-pointer text-xs font-medium">Sections and keys ({d.sections.length})</summary>
              <ul className="mt-1 max-h-48 overflow-auto text-xs">
                {d.sections.map((s) => (
                  <li key={`${s.key}-${s.part}`} className="font-mono">{s.key}{s.part > 1 ? ` (part ${s.part})` : ""}<span className="font-sans text-slate-700"> {s.heading ?? "preamble"}</span></li>
                ))}
              </ul>
            </details>
          )}
        </section>
      ))}
    </div>
  );
}
