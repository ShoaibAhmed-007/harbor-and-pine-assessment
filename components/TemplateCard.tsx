"use client";

import { useEffect, useState } from "react";
import { useSources } from "./SourcesContext";

// A copyable template card. Its text is the ORIGINAL blockquote of the template in the cited section (from /api/sources),
// never model text. If the source cannot be loaded the card says so instead of showing anything else.
// `property` is the property stored with the ANSWER (never the current selector); the section is requested for that scope, so a template written for
// another property is not offered. An answer with no stored property is requested unscoped, exactly as before.
export default function TemplateCard({ sectionId, templateId, property }: { sectionId: string; templateId: string; property?: string }) {
  const { get, request } = useSources();
  const [copied, setCopied] = useState(false);
  useEffect(() => { request([sectionId], property); }, [request, sectionId, property]);
  const entry = get(sectionId, property);
  const tpl = entry?.status === "ready" ? entry.info.templates.find((t) => t.id === templateId) : undefined;

  async function copy() {
    if (!tpl) return;
    try { await navigator.clipboard.writeText(tpl.text); setCopied(true); setTimeout(() => setCopied(false), 2000); } catch { setCopied(false); }
  }

  return (
    <div className="mt-1 rounded-md border border-[var(--stone)] border-l-[3px] border-l-[var(--brass-m)] bg-[#FAF8F0] p-3 text-[var(--ink-g)]" role="group" aria-label={`Template ${templateId}`}>
      {tpl ? (<>
        <div className="flex items-start justify-between gap-2">
          <p className="text-sm font-semibold text-[var(--rf-2)]">{tpl.title}</p>
          <button type="button" onClick={copy} className="min-h-9 shrink-0 rounded-md border border-[var(--rf-3)] bg-white px-3 py-1 text-xs font-medium text-[var(--rf-3)] transition-colors hover:bg-[var(--sage-soft)] focus-visible:outline-2 focus-visible:outline-offset-2">
            {copied ? "Copied" : "Copy template"}
          </button>
        </div>
        <p className="mt-2 whitespace-pre-wrap text-sm text-slate-900">{tpl.text}</p>
        <span role="status" className="sr-only">{copied ? "Template copied to clipboard" : ""}</span>
      </>) : entry?.status === "ready" && entry.info.scope
        ? <p role="note" data-testid="template-scope-notice" className="text-sm text-slate-700">Template {templateId} is not shown for this property: it is written for another property or could not be checked. Review the source before replying.</p>
        : entry?.status === "missing" || entry?.status === "error"
        ? <p className="text-sm text-slate-700">Template {templateId} text is unavailable.</p>
        : <p role="status" className="text-sm text-slate-600">Loading template {templateId}…</p>}
    </div>
  );
}
