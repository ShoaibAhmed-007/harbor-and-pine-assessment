"use client";

import { useEffect, useMemo, useState } from "react";
import CitationChip from "./CitationChip";
import SourceCard from "./SourceCard";
import TemplateCard from "./TemplateCard";
import { useSources } from "./SourcesContext";
import { QuoteText } from "./Markdown";
import { ABSTENTION_OPENING, BANNERS, NOT_COVERED_SENTENCES, ROLE_NOTICE } from "@/lib/shared/strings";
import type { UiAnswer, UiMessage } from "@/lib/shared/types";

// Renders ONLY the server-verified structured answer: claims, verified actors, relationships, not_covered items, fixed
// strings, source-derived template cards and verified quote fragments. It never parses messages.content and never shows
// anything the server did not verify.
const STATUS_LABEL = { answered: "Answered", partial: "Partial answer", not_covered: "Not covered" } as const;
const STATUS_STYLE = {
  answered: "border-[var(--pine)] bg-emerald-50 text-emerald-950",
  partial: "border-sky-700 bg-sky-50 text-sky-950",
  not_covered: "border-amber-600 bg-amber-50 text-amber-950",
} as const;

interface SourceRef { sectionId: string; sectionKey: string; fragments: string[][] }

// Unique cited sections in first-use order, with every verified fragment group that cites each of them.
export function collectSources(a: UiAnswer): SourceRef[] {
  const map = new Map<string, SourceRef>();
  const add = (id: string | null, key: string | null, frags: string[] | null) => {
    if (!id || !key) return;
    const cur = map.get(id) ?? { sectionId: id, sectionKey: key, fragments: [] };
    if (frags && frags.length) cur.fragments.push(frags);
    map.set(id, cur);
  };
  for (const c of a.claims) add(c.section_id, c.section_key, c.quote_fragments);
  for (const r of a.relationships) for (const s of r.sources) add(s.section_id, s.section_key, s.quote_fragments);
  for (const n of a.not_covered) add(n.section_id, n.section_key, n.quote_fragments);
  return [...map.values()];
}

export default function AnswerCard({ message, answer }: { message: UiMessage; answer: UiAnswer }) {
  const { request } = useSources();
  const sources = useMemo(() => collectSources(answer), [answer]);
  const [signals, setSignals] = useState<Record<string, number>>({});
  const spanOf = (askId: string) => answer.asks.find((a) => a.id === askId)?.question_span ?? "";
  const idBase = `m-${message.id}`;

  // Load source details for everything this answer cites (the citations rows list the same sections).
  useEffect(() => { request([...new Set([...sources.map((s) => s.sectionId), ...message.citations.map((c) => c.section_id)])]); }, [request, sources, message.citations]);

  const open = (sectionId: string) => setSignals((s) => ({ ...s, [sectionId]: (s[sectionId] ?? 0) + 1 }));
  const chip = (key: string, id: string) => <CitationChip sectionKey={key} sectionId={id} onOpen={open} />;
  const conflicts = answer.relationships.filter((r) => r.type !== "complementary");
  const abstaining = answer.status === "not_covered";

  return (
    <article aria-label={`Assistant answer: ${STATUS_LABEL[answer.status]}`} className="space-y-3">
      {/* A green "Answered" above a conflict would overstate confidence: the conflict banner is the status in that case (A11). */}
      {!(answer.status === "answered" && conflicts.length > 0) && (
        <div className={`inline-block rounded border-l-4 px-3 py-1 text-sm font-semibold ${STATUS_STYLE[answer.status]}`} data-testid="status-banner">
          {STATUS_LABEL[answer.status]}
        </div>
      )}

      {answer.asker_role_claim && (
        <p role="note" className="rounded border border-slate-300 bg-slate-100 px-3 py-2 text-sm text-slate-900">{ROLE_NOTICE}</p>
      )}

      {conflicts.map((r, i) => (
        <div key={i} role="group" aria-label={BANNERS[r.type as "contradiction" | "ambiguity"]} className="rounded-md border-2 border-orange-600 bg-orange-50 p-3 text-sm text-orange-950">
          <h2 className="font-bold">{BANNERS[r.type as "contradiction" | "ambiguity"]}</h2>
          <p className="mt-1 italic">&ldquo;{spanOf(r.ask_id)}&rdquo;</p>
          <ul className="mt-2 space-y-2">
            {r.sources.map((s, j) => (
              <li key={j}>
                <blockquote className="border-l-4 border-orange-600 bg-white px-3 py-1 text-slate-900">
                  {s.quote_fragments.map((f, k) => <p key={k} className={k ? "mt-1" : ""}><QuoteText text={f} /></p>)}
                </blockquote>
                <div className="mt-1">{chip(s.section_key, s.section_id)}</div>
              </li>
            ))}
          </ul>
          {r.recommendation && <p className="mt-2 font-medium">{r.recommendation}</p>}
        </div>
      ))}

      {answer.claims.length > 0 && (
        <ul className="space-y-2 text-sm text-slate-900">
          {answer.claims.map((c) => (
            <li key={c.id} className="rounded border border-slate-200 bg-white p-3">
              {c.kind === "authority" && c.actor && (
                <span className="mb-1 mr-2 inline-block rounded bg-[var(--navy)] px-2 py-0.5 text-xs font-semibold text-white">Approval: {c.actor}</span>
              )}
              {c.kind === "exception" && <span className="mb-1 mr-2 inline-block rounded bg-slate-200 px-2 py-0.5 text-xs font-semibold text-slate-900">Exception</span>}
              {c.kind === "template" && c.template_id
                ? <TemplateCard sectionId={c.section_id} templateId={c.template_id} />
                : <span>{c.text}</span>}
              {" "}{chip(c.section_key, c.section_id)}
            </li>
          ))}
        </ul>
      )}

      {(answer.not_covered.length > 0 || abstaining) && (
        <div role="group" aria-label="Not covered" className="rounded-md border border-amber-600 bg-amber-50 p-3 text-sm text-amber-950" data-testid="abstention">
          {abstaining && <p className="font-semibold">{ABSTENTION_OPENING}</p>}
          {answer.not_covered.map((n, i) => (
            <div key={i} className={abstaining || i > 0 ? "mt-2" : ""}>
              <p>{NOT_COVERED_SENTENCES[n.reason]} <q>{spanOf(n.ask_id)}</q></p>
              {n.quote_fragments && n.section_key && n.section_id && (
                <blockquote className="mt-1 border-l-4 border-amber-600 bg-white px-3 py-1 text-slate-900">
                  {n.quote_fragments.map((f, k) => <p key={k} className={k ? "mt-1" : ""}><QuoteText text={f} /></p>)}
                  <div className="mt-1">{chip(n.section_key, n.section_id)}</div>
                </blockquote>
              )}
            </div>
          ))}
        </div>
      )}

      {sources.length > 0 && (
        <div role="group" aria-labelledby={`${idBase}-sources`} className="space-y-2">
          <h2 id={`${idBase}-sources`} className="text-sm font-semibold text-slate-800">Sources</h2>
          {sources.map((s) => (
            <SourceCard key={s.sectionId} id={`${idBase}-src-${s.sectionId}`} sectionId={s.sectionId} sectionKey={s.sectionKey}
              fragments={s.fragments} openSignal={signals[s.sectionId] ?? 0} />
          ))}
        </div>
      )}
    </article>
  );
}
