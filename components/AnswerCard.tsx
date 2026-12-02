"use client";

import { useEffect, useMemo, useState } from "react";
import CitationChip from "./CitationChip";
import SourceCard from "./SourceCard";
import GuestReplyDraft from "./GuestReplyDraft";
import SignOffNotice from "./SignOffNotice";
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
  answered: "border-[var(--sage-l)]/60 bg-[var(--rf-2)] text-[var(--leaf)]",
  partial: "border-[var(--brass-m)]/70 bg-[#2B2815] text-[var(--sun)]",
  not_covered: "border-[var(--brass-m)]/70 bg-[#2B2815] text-[var(--sun)]",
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
  useEffect(() => { request([...new Set([...sources.map((s) => s.sectionId), ...message.citations.map((c) => c.section_id)])], answer.property_scope); }, [request, sources, message.citations, answer.property_scope]);

  const open = (sectionId: string) => setSignals((s) => ({ ...s, [sectionId]: (s[sectionId] ?? 0) + 1 }));
  const chip = (key: string, id: string) => <CitationChip sectionKey={key} sectionId={id} onOpen={open} />;
  const conflicts = answer.relationships.filter((r) => r.type !== "complementary");
  const abstaining = answer.status === "not_covered";

  return (
    <article aria-label={`Assistant answer: ${STATUS_LABEL[answer.status]}`} className="hp-rise space-y-3">
      {/* A green "Answered" above a conflict would overstate confidence: the conflict banner is the status in that case (A11). */}
      {!(answer.status === "answered" && conflicts.length > 0) && (
        <div className={`inline-block rounded-md border px-3 py-1 text-[11px] font-semibold uppercase tracking-[0.16em] ${STATUS_STYLE[answer.status]}`} data-testid="status-banner">
          {STATUS_LABEL[answer.status]}
        </div>
      )}

      {answer.asker_role_claim && (
        <p role="note" className="rounded-lg border border-[var(--stone)] bg-[var(--parch-2)] px-4 py-3 text-sm text-[var(--ink-g)]">{ROLE_NOTICE}</p>
      )}

      <SignOffNotice answer={answer} />

      {conflicts.map((r, i) => (
        <div key={i} role="group" aria-label={BANNERS[r.type as "contradiction" | "ambiguity"]} className="rounded-lg border border-[var(--brass-m)] border-l-[5px] bg-[#F2EBD3] p-4 text-sm text-[var(--ink-g)] shadow-[0_16px_40px_-26px_rgba(0,0,0,0.8)]">
          <h2 className="text-lg text-[#5B4A20]">{BANNERS[r.type as "contradiction" | "ambiguity"]}</h2>
          <p className="mt-1 italic text-[#4d4a33]">&ldquo;{spanOf(r.ask_id)}&rdquo;</p>
          <ul className="mt-2 space-y-2">
            {r.sources.map((s, j) => (
              <li key={j}>
                <blockquote className="rounded-md border-l-[3px] border-[var(--brass-m)] bg-[var(--parch)] px-3 py-2 text-[var(--ink-g)]">
                  {s.quote_fragments.map((f, k) => <p key={k} className={k ? "mt-1" : ""}><QuoteText text={f} /></p>)}
                </blockquote>
                <div className="mt-1">{chip(s.section_key, s.section_id)}</div>
              </li>
            ))}
          </ul>
          {r.recommendation && <p className="mt-3 border-t border-[var(--brass-m)]/50 pt-3 font-medium text-[#4a3d18]">{r.recommendation}</p>}
        </div>
      ))}

      {answer.claims.length > 0 && (
        <ul className="hp-parchment divide-y divide-[var(--line-light)] rounded-lg text-[15px] shadow-[0_16px_40px_-28px_rgba(0,0,0,0.9)]">
          {answer.claims.map((c) => (
            <li key={c.id} className="px-5 py-4 leading-relaxed">
              {c.kind === "authority" && c.actor && (
                <span className="mb-1 mr-2 inline-block rounded bg-[var(--rf-3)] px-2 py-0.5 text-xs font-semibold text-[var(--parch)]">Approval: {c.actor}</span>
              )}
              {c.kind === "exception" && <span className="mb-1 mr-2 inline-block rounded bg-[var(--stone)] px-2 py-0.5 text-xs font-semibold text-[var(--ink-g)]">Exception</span>}
              {c.kind === "template" && c.template_id
                ? <TemplateCard sectionId={c.section_id} templateId={c.template_id} property={answer.property_scope} />
                : <span>{c.text}</span>}
              {" "}{chip(c.section_key, c.section_id)}
            </li>
          ))}
        </ul>
      )}

      <GuestReplyDraft answer={answer} idBase={idBase} />

      {(answer.not_covered.length > 0 || abstaining) && (
        <div role="group" aria-label="Not covered" className="rounded-lg border border-amber-800/30 border-l-[5px] border-l-[var(--brass-m)] bg-[#F2EBD3] p-4 text-sm text-[var(--ink-g)]" data-testid="abstention">
          {abstaining && <p className="font-semibold">{ABSTENTION_OPENING}</p>}
          {answer.not_covered.map((n, i) => (
            <div key={i} className={abstaining || i > 0 ? "mt-2" : ""}>
              <p>{NOT_COVERED_SENTENCES[n.reason]} <q>{spanOf(n.ask_id)}</q></p>
              {n.quote_fragments && n.section_key && n.section_id && (
                <blockquote className="mt-2 rounded-md border-l-[3px] border-[var(--brass-m)] bg-[var(--parch)] px-3 py-2 text-[var(--ink-g)]">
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
          <h2 id={`${idBase}-sources`} className="text-lg text-[var(--on-dark-mid)]">Sources</h2>
          {sources.map((s) => (
            <SourceCard key={s.sectionId} id={`${idBase}-src-${s.sectionId}`} sectionId={s.sectionId} sectionKey={s.sectionKey}
              fragments={s.fragments} openSignal={signals[s.sectionId] ?? 0} property={answer.property_scope} />
          ))}
        </div>
      )}
    </article>
  );
}
