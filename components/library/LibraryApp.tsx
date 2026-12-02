"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import Atmosphere from "../atmosphere/Atmosphere";
import AtmosphereSelect from "../atmosphere/AtmosphereSelect";
import { useAtmosphere } from "../atmosphere/useAtmosphere";
import { useProperty } from "../atmosphere/useProperty";
import BrandMark from "../BrandMark";
import Markdown from "../Markdown";
import { ApiError, api } from "@/lib/ui/api";
import { getAtmosphere } from "@/lib/ui/atmospheres";
import { GENERIC_ERROR } from "@/lib/shared/strings";
import { askAboutDocument, askAboutSection, chatHref } from "@/lib/shared/library";
import { propertyById } from "@/lib/shared/properties";
import type { LibraryBadge, LibraryDoc, LibraryDocument, LibraryList, LibrarySection } from "@/lib/shared/types";

// Read-only SOP Library: browse, search and read the stored SOPs. Text is the stored section text (rendered by the same safe Markdown renderer as the
// source cards), never generated or paraphrased. The property filter is the same persisted selection the chat uses.
const secId = (s: { section_key: string; part: number }) => `sec-${s.section_key}${s.part > 1 ? `-p${s.part}` : ""}`.replace(/[^A-Za-z0-9-]+/g, "-");
const names = (ids: string[]) => ids.map((i) => propertyById(i)?.name).filter(Boolean).join(", ");
const BADGE: Record<LibraryBadge, (s: LibrarySection) => string> = {
  shared: () => "Shared", all_properties: () => "All properties", property_specific: (s) => `Property-specific: ${names(s.badge_properties)}`,
  multi_property: (s) => `Multiple properties: ${names(s.badge_properties)}`, mixed: () => "Mixed: shared text with rows for specific properties",
};

type Loaded<T> = { key: string; data?: T; error?: string } | null;
function useLoad<T>(key: string, load: () => Promise<T>, nonce: number, enabled = true): { loading: boolean; data?: T; error?: string } {
  const [res, setRes] = useState<Loaded<T>>(null);
  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    load().then((data) => { if (!cancelled) setRes({ key, data }); })
      .catch((e) => { if (!cancelled) setRes({ key, error: e instanceof ApiError ? e.message : GENERIC_ERROR }); });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, nonce, enabled]);
  const done = res && res.key === key;
  return { loading: !done, data: done ? res.data : undefined, error: done ? res.error : undefined };
}

export default function LibraryApp({ docKey }: { docKey?: string }) {
  const [atmosphere, setAtmosphere] = useAtmosphere();
  const [property, setProperty] = useProperty();
  const [text, setText] = useState("");
  const [query, setQuery] = useState("");
  const [nonce, setNonce] = useState(0);
  useEffect(() => { const t = setTimeout(() => setQuery(text.trim()), 300); return () => clearTimeout(t); }, [text]);

  const list = useLoad<LibraryList>(`list|${query}|${property}`, () => api.listSops(query || undefined, property), nonce, !docKey);
  const doc = useLoad<LibraryDocument>(`doc|${docKey ?? ""}|${property}`, () => api.getSop(docKey ?? "", property), nonce, Boolean(docKey));
  const view = docKey ? doc : list;

  useEffect(() => {
    if (docKey && doc.data && window.location.hash) document.getElementById(window.location.hash.slice(1))?.scrollIntoView?.({ block: "start" });
  }, [docKey, doc.data]);

  const scoped = propertyById(property);
  const hidden = docKey ? doc.data?.hidden_sections ?? 0 : list.data?.hidden_sections ?? 0;
  return (
    <div className="hp-shell relative isolate flex min-h-dvh flex-col overflow-hidden">
      <Atmosphere id={atmosphere} calm className="-z-10" />
      <header className="relative z-20 flex flex-wrap items-center gap-2 px-3 py-2.5 text-[var(--on-dark)] md:px-6">
        <Link href="/" className="hp-press flex min-h-10 items-center gap-2 rounded-full border border-[rgba(217,198,154,0.28)] bg-[rgba(6,26,20,0.45)] px-3.5 py-1.5 text-sm backdrop-blur-md hover:bg-[rgba(6,26,20,0.6)]">
          <span aria-hidden="true">←</span>Back to chat
        </Link>
        <AtmosphereSelect value={property} onChange={(id) => { setAtmosphere(id); setProperty(getAtmosphere(id).property); }} />
        <span className="flex-1" aria-hidden="true" />
        <p className="flex items-center gap-2 font-serif text-lg"><BrandMark className="h-6 w-6 text-[var(--sun)]" /><span>Harbor &amp; Pine</span></p>
      </header>

      <main className="relative z-10 mx-auto w-full max-w-5xl flex-1 px-3 pb-16 md:px-6" aria-busy={view.loading}>
        <h1 className="mt-4 text-[clamp(1.75rem,3.6vw,2.4rem)] leading-tight text-[var(--on-dark)] [text-shadow:0_2px_24px_rgba(0,0,0,0.45)]">{docKey && doc.data ? doc.data.document.title : "SOP Library"}</h1>
        {!docKey && <p className="mt-2 max-w-2xl text-[15px] text-[var(--on-dark-mid)]">The official SOPs, exactly as stored. Read-only: ask the assistant if you want an answer with citations.</p>}
        <p data-testid="library-scope" className="mt-3 text-sm text-[var(--on-dark-mid)]">
          Showing: <span className="font-medium text-[var(--sun)]">{scoped?.name ?? "All properties"}</span>
          {scoped && property !== "all" && <> plus sections shared by all properties.{hidden > 0 && <> {hidden} {hidden === 1 ? "section" : "sections"} for other properties {hidden === 1 ? "is" : "are"} hidden.</>}</>}
        </p>

        {!docKey && (
          <form role="search" onSubmit={(e) => { e.preventDefault(); setQuery(text.trim()); }} className="mt-4">
            <label htmlFor="library-search" className="sr-only">Search the SOPs</label>
            <input id="library-search" type="search" value={text} onChange={(e) => setText(e.target.value)} placeholder="Search titles, headings and text…" maxLength={100}
              className="w-full rounded-full border border-[rgba(217,198,154,0.3)] bg-[rgba(6,26,20,0.6)] px-5 py-3 text-[15px] text-[var(--on-dark)] placeholder:text-[rgba(238,240,226,0.66)] backdrop-blur-md focus-visible:outline-2 focus-visible:outline-[var(--sun)]" />
          </form>
        )}

        <div className="mt-5">
          {view.loading && <p role="status" className="hp-glass-dark rounded-2xl px-5 py-4 text-sm text-[var(--on-dark)]">Loading the SOP library…</p>}
          {!view.loading && view.error && (
            <div role="alert" className="rounded-lg border border-red-300/40 border-l-[5px] border-l-[#B4513F] bg-[#2B1613] px-5 py-4 text-sm text-red-50">
              <p>{view.error}</p>
              <button type="button" onClick={() => setNonce((n) => n + 1)} className="hp-press mt-3 rounded-full border border-red-200/50 px-4 py-1.5 text-xs font-semibold hover:bg-white/10">Try again</button>
            </div>
          )}
          {!view.loading && !view.error && !docKey && list.data && <ListView data={list.data} />}
          {!view.loading && !view.error && docKey && doc.data && <DocumentView data={doc.data} />}
        </div>
      </main>
    </div>
  );
}

function DocMeta({ d }: { d: LibraryDoc }) {
  return (
    <dl className="mt-1 flex flex-wrap gap-x-4 gap-y-0.5 text-xs text-slate-700">
      <div className="flex gap-1"><dt className="font-medium">Owner:</dt><dd>{d.owner ?? "not recorded"}</dd></div>
      <div className="flex gap-1"><dt className="font-medium">Last reviewed:</dt><dd>{d.last_reviewed ?? "not recorded"}</dd></div>
      <div className="flex gap-1"><dt className="font-medium">Version:</dt><dd>{d.version}</dd></div>
      {d.applies_to && <div className="flex gap-1"><dt className="font-medium">Applies to:</dt><dd>{d.applies_to}</dd></div>}
    </dl>
  );
}

function ListView({ data }: { data: LibraryList }) {
  const searching = data.query !== null;
  return (
    <div className="space-y-5">
      {searching && (
        <section aria-label="Search results" className="space-y-2">
          <h2 className="text-lg text-[var(--on-dark-mid)]">{data.hits.length ? `Matches for “${data.query}”` : ""}</h2>
          <ul className="space-y-2">
            {data.hits.map((h, i) => (
              <li key={i}>
                <Link href={h.section_key ? `/library/${h.doc_key}#${secId({ section_key: h.section_key, part: 1 })}` : `/library/${h.doc_key}`}
                  className="hp-press hp-parchment block rounded-lg px-4 py-3 text-sm hover:bg-white">
                  <span className="block text-xs text-slate-600">{h.doc_title}{h.heading && h.hit_in !== "title" ? ` › ${h.heading}` : ""} · matched in {h.hit_in}</span>
                  <span className="mt-0.5 block">{h.snippet}</span>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}
      {data.documents.length === 0 ? (
        <p role="status" data-testid="library-empty" className="hp-glass-dark rounded-2xl px-5 py-4 text-sm text-[var(--on-dark)]">
          {searching ? `No SOP matches “${data.query}” for the selected property. Try a different word or property.` : "No SOPs are available for the selected property."}
        </p>
      ) : (
        <ul aria-label="SOP documents" className="grid gap-3 sm:grid-cols-2">
          {data.documents.map((d) => (
            <li key={d.doc_key} className="hp-parchment flex flex-col rounded-lg px-5 py-4 shadow-[0_16px_40px_-28px_rgba(0,0,0,0.9)]">
              <h2 className="text-lg text-[var(--rf-2)]"><Link href={`/library/${d.doc_key}`} className="underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-[var(--rf-3)]">{d.title}</Link></h2>
              <DocMeta d={d} />
              <p className="mt-1 text-xs text-slate-600">{d.section_count} {d.section_count === 1 ? "section" : "sections"}{d.matches ? ` · ${d.matches} ${d.matches === 1 ? "match" : "matches"}` : ""}</p>
              <div className="mt-3 flex flex-wrap gap-2 pt-1">
                <Link href={`/library/${d.doc_key}`} className="hp-press rounded-full border border-[var(--rf-3)] bg-[var(--rf-3)] px-4 py-1.5 text-xs font-semibold text-[var(--parch)] hover:bg-[#226244]">Read</Link>
                <Link href={chatHref(askAboutDocument(d.title))} className="hp-press rounded-full border border-[var(--rf-3)] px-4 py-1.5 text-xs font-semibold text-[var(--rf-3)] hover:bg-white">Ask about this SOP</Link>
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function DocumentView({ data }: { data: LibraryDocument }) {
  const d = data.document;
  const toc = data.sections.filter((s) => s.part === 1 && s.heading);
  return (
    <div className="space-y-4">
      <div className="hp-parchment rounded-lg px-5 py-4">
        <DocMeta d={d} />
        <div className="mt-3 flex flex-wrap gap-2">
          <Link href={chatHref(askAboutDocument(d.title))} className="hp-press rounded-full border border-[var(--rf-3)] bg-[var(--rf-3)] px-4 py-1.5 text-xs font-semibold text-[var(--parch)] hover:bg-[#226244]">Ask about this SOP</Link>
          <Link href="/library" className="hp-press rounded-full border border-[var(--rf-3)] px-4 py-1.5 text-xs font-semibold text-[var(--rf-3)] hover:bg-white">All SOPs</Link>
        </div>
      </div>
      {data.sections.length === 0 && <p role="status" data-testid="library-empty" className="hp-glass-dark rounded-2xl px-5 py-4 text-sm text-[var(--on-dark)]">Nothing in this SOP is available for the selected property.</p>}
      <div className="md:grid md:grid-cols-[14rem_minmax(0,1fr)] md:gap-5">
        {toc.length > 0 && (
          <nav aria-label="Sections" className="mb-4 md:sticky md:top-4 md:mb-0 md:self-start">
            <details className="hp-glass-dark rounded-2xl px-4 py-3 text-sm text-[var(--on-dark)] md:[&>summary]:hidden" open>
              <summary className="cursor-pointer font-medium md:cursor-default">Sections</summary>
              <ol className="mt-2 space-y-1">
                {toc.map((s) => <li key={s.id}><a href={`#${secId(s)}`} className="block rounded px-1 py-0.5 text-[var(--on-dark-mid)] hover:text-[var(--on-dark)] focus-visible:outline-2 focus-visible:outline-[var(--sun)]">{s.heading}</a></li>)}
              </ol>
            </details>
          </nav>
        )}
        <div className="min-w-0 space-y-3">{data.sections.map((s) => <SectionView key={s.id} s={s} doc={d} />)}</div>
      </div>
    </div>
  );
}

function SectionView({ s, doc }: { s: LibrarySection; doc: LibraryDoc }) {
  const id = secId(s);
  const H = s.depth <= 1 ? "h2" : "h3";
  return (
    <section id={id} aria-labelledby={`${id}-h`} className="hp-parchment scroll-mt-4 rounded-lg px-5 py-4 text-[15px] shadow-[0_16px_40px_-28px_rgba(0,0,0,0.9)]">
      {s.part === 1 && s.heading && (
        <div className="mb-2 flex flex-wrap items-baseline gap-x-3 gap-y-1">
          <H id={`${id}-h`} className={`${s.depth <= 1 ? "text-xl" : "text-lg"} text-[var(--rf-2)]`}>{s.heading}</H>
          <span data-testid="section-badge" data-badge={s.badge} className="rounded border border-[var(--stone)] bg-[#FAF8F0] px-2 py-0.5 text-[11px] font-semibold uppercase tracking-[0.1em] text-slate-700">{BADGE[s.badge](s)}</span>
        </div>
      )}
      {s.mode === "disabled" ? (
        <p role="note" data-testid="section-unseparable" className="rounded-md border border-amber-800/30 border-l-[4px] border-l-[var(--brass-m)] bg-[#F2EBD3] px-3 py-2 text-sm text-[var(--ink-g)]">
          This section contains shared or mixed-property instructions that cannot be safely separated for the selected property, so its text is not shown here. Choose &ldquo;All properties&rdquo; to read the section in full, or ask the assistant for a cited answer.
        </p>
      ) : (
        <>
          {s.mode === "filtered" && <p role="note" data-testid="section-filtered" className="mb-2 text-xs italic text-slate-600">{s.hidden_rows} {s.hidden_rows === 1 ? "line" : "lines"} for other properties {s.hidden_rows === 1 ? "is" : "are"} not shown. The text below is unchanged.</p>}
          {s.mode === "full" && s.badge === "mixed" && <p role="note" className="mb-2 text-xs italic text-slate-600">This section contains rows or clauses for specific properties. Choose a property to filter them.</p>}
          <div className="text-[var(--ink-g)]"><Markdown source={s.content_md ?? ""} /></div>
        </>
      )}
      {s.part === 1 && s.heading && (
        <p className="mt-3"><Link href={chatHref(askAboutSection(doc.title, s.heading))} className="hp-press text-xs font-semibold text-[var(--rf-3)] underline underline-offset-2">Ask about this section</Link></p>
      )}
    </section>
  );
}
