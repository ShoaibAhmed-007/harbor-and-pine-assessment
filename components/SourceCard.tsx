"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Markdown, { QuoteText } from "./Markdown";
import { useSources } from "./SourcesContext";
import { chipLabel } from "@/lib/shared/chip";

// A source card: SOP title, section path, owner, last-reviewed date, the VERIFIED quote fragments as a quote block, and the
// full section (from content_md) in a collapsible panel. Every field comes from /api/sources or the verified answer; when a
// value is absent the card says so instead of guessing.
export interface SourceCardProps {
  id: string;                    // DOM id base
  sectionId: string;
  sectionKey: string;
  fragments: string[][];         // verified fragment groups citing this section
  openSignal: number;            // increments when a chip asks to open this card
  property?: string;             // the property the ANSWER was generated under (stored with it); never the currently selected property
}

export default function SourceCard({ id, sectionId, sectionKey, fragments, openSignal, property }: SourceCardProps) {
  const { get: getAny, request: requestAny } = useSources();
  const get = (sid: string) => getAny(sid, property);
  const request = useCallback((ids: string[]) => requestAny(ids, property), [requestAny, property]);
  const entry = get(sectionId);
  const [expanded, setExpanded] = useState(false);
  const [showCurrent, setShowCurrent] = useState(false);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const [seenSignal, setSeenSignal] = useState(openSignal);
  // A chip asked to open this card: expand it (derived during render), then scroll and focus in an effect.
  if (openSignal !== seenSignal) { setSeenSignal(openSignal); setExpanded(true); }

  useEffect(() => { request([sectionId]); }, [request, sectionId]);
  useEffect(() => {
    if (openSignal > 0) { headingRef.current?.scrollIntoView?.({ block: "nearest" }); headingRef.current?.focus(); }
  }, [openSignal]);

  const info = entry?.status === "ready" ? entry.info : null;
  const currentId = info?.currency.state === "updated" ? info.currency.current_section_id : null;
  useEffect(() => { if (showCurrent && currentId) request([currentId]); }, [showCurrent, currentId, request]);
  const current = currentId ? get(currentId) : undefined;

  return (
    <section id={id} aria-label={`${info ? info.doc.title : "SOP section"}, ${chipLabel(sectionKey)}`} className="rounded-lg border border-[var(--stone)] border-l-4 border-l-[var(--moss)] bg-[var(--parch)] px-5 py-4 text-sm text-[var(--ink-g)] shadow-[var(--shadow-soft)]">
      <h3 id={`${id}-h`} ref={headingRef} tabIndex={-1} className="font-serif text-base text-[var(--rf-2)] focus-visible:outline-2 focus-visible:outline-[var(--rf-3)]">
        {info ? info.doc.title : chipLabel(sectionKey)}
      </h3>
      {info && <p className="text-xs text-slate-600">{[chipLabel(info.section_key), ...info.heading_path.slice(1)].join(" › ")}</p>}

      {entry?.status === "loading" && <p role="status" className="mt-1 text-xs text-slate-600">Loading source details…</p>}
      {(entry?.status === "missing" || entry?.status === "error") && (
        <p className="mt-1 text-xs text-slate-700">
          Source details are unavailable. The verified quote below is still exactly what the SOP says.
          {entry.status === "error" && <> <button type="button" onClick={() => request([sectionId])} className="inline-flex min-h-8 items-center underline">Retry</button></>}
        </p>
      )}

      {info && (
        <dl className="mt-1 flex flex-wrap gap-x-4 text-xs text-slate-700">
          <div className="flex gap-1"><dt className="font-medium">Owner:</dt><dd>{info.doc.owner ?? "not recorded"}</dd></div>
          <div className="flex gap-1"><dt className="font-medium">Last reviewed:</dt><dd>{info.doc.last_reviewed ?? "not recorded"}</dd></div>
        </dl>
      )}

      {info?.currency.state === "updated" && (
        <p className="mt-2 rounded bg-amber-100 px-2 py-1 text-xs text-amber-950">
          <strong>Updated since.</strong> This SOP section has changed after this answer was given.{" "}
          <button type="button" aria-expanded={showCurrent} onClick={() => setShowCurrent((v) => !v)} className="inline-flex min-h-8 items-center underline">
            {showCurrent ? "Hide current section" : "Show current section"}
          </button>
        </p>
      )}
      {info?.currency.state === "removed" && (
        <p className="mt-2 rounded bg-slate-200 px-2 py-1 text-xs text-slate-900"><strong>Removed.</strong> This SOP section is no longer part of the SOP set.</p>
      )}

      <div className="mt-2 space-y-2" aria-label="Verified quote">
        {fragments.map((group, i) => (
          <blockquote key={i} className="rounded-md border-l-2 border-[var(--moss)] bg-[#FAF8F0] px-3 py-1.5 text-[var(--ink-g)]">
            {group.map((f, j) => <p key={j} className={j ? "mt-1" : ""}><QuoteText text={f} /></p>)}
          </blockquote>
        ))}
      </div>

      {info?.scope?.expansion === "disabled" && (
        <p data-testid="source-scope-notice" className="mt-2 rounded border border-[var(--stone)] bg-[#FAF8F0] px-2 py-1.5 text-xs text-slate-700">
          This section also contains information for other properties, so its full text is not shown for this property. A quotation is displayed only if it passed the check that excludes other properties&apos; names and details.
        </p>
      )}
      {info && info.scope?.expansion !== "disabled" && (
        <div className="mt-2">
          <button type="button" aria-expanded={expanded} aria-controls={`${id}-full`} onClick={() => setExpanded((v) => !v)}
            className="inline-flex min-h-8 items-center text-xs font-semibold text-[var(--rf-3)] underline underline-offset-2 focus-visible:outline-2 focus-visible:outline-offset-2">
            {expanded ? "Hide full section" : "View full section"}
          </button>
          {expanded && <div id={`${id}-full`} className="mt-2 rounded border border-slate-200 bg-slate-50 p-2">
            {info.scope?.expansion === "filtered" && <p data-testid="source-scope-notice" className="mb-2 text-xs italic text-slate-600">{info.scope.hidden_rows} {info.scope.hidden_rows === 1 ? "line" : "lines"} for other properties {info.scope.hidden_rows === 1 ? "is" : "are"} not shown. The text below is unchanged.</p>}
            <Markdown source={info.content_md} /></div>}
        </div>
      )}

      {showCurrent && (
        <div className="mt-2 rounded border border-amber-300 bg-white p-2" aria-label="Current section">
          {current?.status === "ready" ? (<>
            <p className="text-xs font-medium">{chipLabel(current.info.section_key)} · current version</p>
            <Markdown source={current.info.content_md} />
          </>) : current?.status === "loading" || !current ? <p role="status" className="text-xs">Loading current section…</p>
            : <p className="text-xs">The current section is unavailable.</p>}
        </div>
      )}
    </section>
  );
}
