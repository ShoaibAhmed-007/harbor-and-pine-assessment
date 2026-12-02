"use client";

import { useEffect, useState } from "react";
import { useSources } from "./SourcesContext";

// A copyable template card. Its text is the ORIGINAL blockquote of the template in the cited section (from /api/sources),
// never model text. If the source cannot be loaded the card says so instead of showing anything else.
export default function TemplateCard({ sectionId, templateId }: { sectionId: string; templateId: string }) {
  const { get, request } = useSources();
  const [copied, setCopied] = useState(false);
  useEffect(() => { request([sectionId]); }, [request, sectionId]);
  const entry = get(sectionId);
  const tpl = entry?.status === "ready" ? entry.info.templates.find((t) => t.id === templateId) : undefined;

  async function copy() {
    if (!tpl) return;
    try { await navigator.clipboard.writeText(tpl.text); setCopied(true); setTimeout(() => setCopied(false), 2000); } catch { setCopied(false); }
  }

  return (
    <div className="mt-1 rounded-md border border-slate-300 bg-white p-3" role="group" aria-label={`Template ${templateId}`}>
      {tpl ? (<>
        <div className="flex items-start justify-between gap-2">
          <p className="text-sm font-semibold text-[var(--navy)]">{tpl.title}</p>
          <button type="button" onClick={copy} className="min-h-9 shrink-0 rounded border border-[var(--navy)] px-3 py-1 text-xs font-medium text-[var(--navy)] hover:bg-slate-100 focus-visible:outline-2 focus-visible:outline-offset-2">
            {copied ? "Copied" : "Copy template"}
          </button>
        </div>
        <p className="mt-2 whitespace-pre-wrap text-sm text-slate-900">{tpl.text}</p>
        <span role="status" className="sr-only">{copied ? "Template copied to clipboard" : ""}</span>
      </>) : entry?.status === "missing" || entry?.status === "error"
        ? <p className="text-sm text-slate-700">Template {templateId} text is unavailable.</p>
        : <p role="status" className="text-sm text-slate-600">Loading template {templateId}…</p>}
    </div>
  );
}
