"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import Header from "./Header";
import Sidebar from "./Sidebar";
import Composer from "./Composer";
import Atmosphere from "./atmosphere/Atmosphere";
import { useAtmosphere } from "./atmosphere/useAtmosphere";
import { useProperty } from "./atmosphere/useProperty";
import { getAtmosphere } from "@/lib/ui/atmospheres";
import { propertyById } from "@/lib/shared/properties";
import EmptyState from "./EmptyState";
import ProgressSteps from "./ProgressSteps";
import ErrorNotice from "./ErrorNotice";
import AnswerCard from "./AnswerCard";
import { SourcesProvider } from "./SourcesContext";
import { ApiError, api } from "@/lib/ui/api";
import { GENERIC_ERROR } from "@/lib/shared/strings";
import { isUiAnswer, type UiMessage, type UiSession } from "@/lib/shared/types";
import { createClient } from "@/lib/supabase/browser";

// The chat shell. It talks only to the existing authenticated API; the browser never calls OpenAI. It renders the structured
// `answer` and `citations` fields, never messages.content. One turn at a time per tab (the composer and history are disabled
// while pending); that is UX, not server-side concurrency control.
interface Notice { id: number; message: string; question: string; retryAfter?: number; retryable: boolean; reuseLast: boolean }

let localId = 0;
let noticeSeq = 0;
const nextLocalId = () => `local-${++localId}`;
const normalize = (m: UiMessage): UiMessage => ({ ...m, citations: m.citations ?? [], answer: m.answer ?? null });

export default function ChatApp({ email, onSignOut, isAdmin = false, initialQuestion }: { email: string; onSignOut?: () => Promise<void>; isAdmin?: boolean; initialQuestion?: string }) {
  const router = useRouter();
  const [sessions, setSessions] = useState<UiSession[]>([]);
  const [sidebarError, setSidebarError] = useState<string | null>(null);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [messages, setMessages] = useState<UiMessage[]>([]);
  const [loadingSession, setLoadingSession] = useState(false);
  const [pending, setPending] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [announce, setAnnounce] = useState("");
  const [atmosphere, setAtmosphere] = useAtmosphere();
  const [property, setProperty] = useProperty();           // retrieval scope: separate from the visual atmosphere
  const [scopes, setScopes] = useState<Record<string, string>>({});   // property each message sent in THIS tab was asked under (never rewritten afterwards)
  const pendingRef = useRef(false);
  const endRef = useRef<HTMLDivElement>(null);

  const toLogin = useCallback(() => { router.replace("/login"); router.refresh(); }, [router]);
  const fail = useCallback((e: unknown, setter: (m: string) => void) => {
    if (e instanceof ApiError && e.isUnauthorized) { toLogin(); return; }
    setter(e instanceof ApiError ? e.message : GENERIC_ERROR);
  }, [toLogin]);

  const refreshSessions = useCallback(async () => {
    try { setSessions(await api.listSessions()); setSidebarError(null); } catch (e) { fail(e, setSidebarError); }
  }, [fail]);
  useEffect(() => {
    let cancelled = false;
    api.listSessions().then((l) => { if (!cancelled) { setSessions(l); setSidebarError(null); } })
      .catch((e) => { if (!cancelled) fail(e, setSidebarError); });
    return () => { cancelled = true; };
  }, [fail]);

  useEffect(() => {
    // An empty conversation shows the empty state from its top; only real content scrolls to the end.
    if (messages.length === 0 && !pending && !notice) { endRef.current?.closest("main")?.scrollTo?.({ top: 0 }); return; }
    endRef.current?.scrollIntoView?.({ block: "end" });
  }, [messages, pending, notice]);
  useEffect(() => {
    const onResize = () => { if (window.innerWidth >= 768) setDrawerOpen(false); };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  const loadSession = useCallback(async (id: string): Promise<boolean> => {
    setLoadingSession(true);
    try {
      const s = await api.getSession(id);
      setActiveId(id); setMessages(s.messages.map(normalize)); setNotice(null);
      return true;
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) { setActiveId(null); setMessages([]); setNotice({ id: ++noticeSeq, message: "That conversation no longer exists.", question: "", retryable: false, reuseLast: false }); void refreshSessions(); }
      else if (e instanceof ApiError && e.isUnauthorized) toLogin();
      else setNotice({ id: ++noticeSeq, message: e instanceof ApiError ? e.message : GENERIC_ERROR, question: "", retryable: false, reuseLast: false });
      return false;
    } finally { setLoadingSession(false); }
  }, [refreshSessions, toLogin]);

  const send = useCallback(async (question: string, opts: { reuseLast?: boolean } = {}) => {
    if (pendingRef.current) return;                       // single flight
    pendingRef.current = true; setPending(true); setNotice(null);
    if (!opts.reuseLast) {
      const id = nextLocalId();
      setScopes((s) => ({ ...s, [id]: propertyById(property)?.name ?? "All properties" }));
      setMessages((m) => [...m, { id, role: "user", status: null, content: question, answer: null, citations: [] }]);
    }
    try {
      const res = await api.sendChat(question, activeId, undefined, property);
      const msg = normalize(res.message);
      setActiveId(res.session_id);
      if (msg.status !== "error" && !isUiAnswer(msg.answer)) throw new ApiError(502, "bad_response", GENERIC_ERROR);   // never render an unverified shape
      setMessages((m) => [...m, msg]);
      setAnnounce(msg.status === "not_covered" ? "Answer received: not covered." : msg.status === "partial" ? "Answer received: partial answer." : "Answer received.");
      void refreshSessions();
    } catch (e) {
      if (e instanceof ApiError && e.isUnauthorized) { toLogin(); return; }
      const err = e instanceof ApiError ? e : new ApiError(0, "unknown", GENERIC_ERROR);
      if (err.serverRecordedTurn && err.extra.sessionId) {
        // The server persisted this turn (including an `error` assistant message): show the true history, retry from there.
        void refreshSessions();
        if (await loadSession(err.extra.sessionId)) { setAnnounce("The request failed."); return; }
      }
      setNotice({ id: ++noticeSeq, message: err.message, question, retryAfter: err.isRateLimit ? err.extra.retryAfter : undefined, retryable: err.status !== 400 && err.status !== 413 && err.status !== 404, reuseLast: true });
      setAnnounce("The request failed.");
    } finally { pendingRef.current = false; setPending(false); }
  }, [activeId, loadSession, property, refreshSessions, toLogin]);

  const newConversation = () => { if (pendingRef.current) return; setActiveId(null); setMessages([]); setNotice(null); };
  const retryNotice = () => { if (notice) void send(notice.question, { reuseLast: notice.reuseLast }); };
  const retryLast = () => {
    const lastUser = [...messages].reverse().find((m) => m.role === "user");
    if (lastUser) void send(lastUser.content);
  };

  async function signOut() {
    try { await (onSignOut ? onSignOut() : createClient().auth.signOut()); } finally { toLogin(); }
  }

  const rename = async (id: string, title: string) => {
    try { const s = await api.renameSession(id, title); setSessions((l) => l.map((x) => (x.id === id ? s : x))); setSidebarError(null); }
    catch (e) { fail(e, setSidebarError); }
  };
  const del = async (id: string) => {
    try { await api.deleteSession(id); setSessions((l) => l.filter((x) => x.id !== id)); setSidebarError(null); if (activeId === id) newConversation(); }
    catch (e) { fail(e, setSidebarError); }
  };

  const lastIndex = messages.length - 1;
  const empty = messages.length === 0 && !pending && !loadingSession;
  return (
    <SourcesProvider>
      <div className="hp-shell relative isolate flex h-dvh flex-col overflow-hidden">
        <Atmosphere id={atmosphere} calm={!empty} className="-z-10" />
        <a href="#composer" className="sr-only focus:not-sr-only focus:absolute focus:z-50 focus:rounded-md focus:bg-[var(--parch)] focus:px-4 focus:py-2 focus:text-[var(--ink-g)] focus:shadow">Skip to the question box</a>
        <div className="relative z-10 flex min-h-0 flex-1">
          <Sidebar sessions={sessions} activeId={activeId} busy={pending} error={sidebarError} drawerOpen={drawerOpen} onClose={() => setDrawerOpen(false)}
            onNew={newConversation} onSelect={(id) => void loadSession(id)} onRename={rename} onDelete={del} />
          <div className="flex min-w-0 flex-1 flex-col" inert={drawerOpen}>
            <Header email={email} isAdmin={isAdmin} onSignOut={() => void signOut()} onMenu={() => setDrawerOpen(true)} menuOpen={drawerOpen} atmosphere={property} onAtmosphere={(id) => { setAtmosphere(id); setProperty(getAtmosphere(id).property); }} />
            <div className="relative flex min-h-0 flex-1 flex-col">
            <main className="hp-fade-edges relative min-h-0 flex-1 overflow-y-auto px-3 md:px-6" aria-label="Conversation" aria-busy={pending || loadingSession}>
              <div className="mx-auto max-w-3xl space-y-5 py-5 sm:py-7">
                {loadingSession && <p role="status" className="hp-rise hp-glass-dark rounded-2xl px-5 py-3.5 text-sm text-[var(--on-dark)]">Loading conversation…</p>}
                {!loadingSession && messages.length === 0 && !pending && <EmptyState onPick={(q) => void send(q)} disabled={pending} />}
                {messages.map((m, i) => m.role === "user" ? (
                  <div key={m.id} className="hp-rise flex flex-col items-end gap-1"><p className="max-w-[85%] whitespace-pre-wrap rounded-2xl rounded-br-md border border-[rgba(217,198,154,0.24)] bg-[rgba(27,80,56,0.62)] px-4 py-3 backdrop-blur-md shadow-[0_12px_30px_-16px_rgba(0,0,0,0.8)] text-[15px] leading-relaxed text-[var(--on-dark)]">{m.content}</p>{scopes[m.id] && <span data-testid="message-scope" className="px-1 text-[11px] text-[var(--on-dark-mid)]">Asked for: {scopes[m.id]}</span>}</div>
                ) : m.status === "error" || !isUiAnswer(m.answer) ? (
                  <ErrorNotice key={m.id} message={GENERIC_ERROR} onRetry={i === lastIndex && !pending ? retryLast : undefined} />
                ) : (
                  <AnswerCard key={m.id} message={m} answer={m.answer} />
                ))}
                {pending && <ProgressSteps />}
                {notice && <ErrorNotice key={notice.id} message={notice.message} retryAfter={notice.retryAfter} onRetry={notice.retryable ? retryNotice : undefined} />}
                <div ref={endRef} />
              </div>
            </main>
            </div>
            <Composer pending={pending} onSend={(q) => void send(q)} initialText={initialQuestion} scopeLabel={propertyById(property)?.name ?? "All properties"} />
          </div>
        </div>
        <div aria-live="polite" role="status" className="sr-only">{announce}</div>
      </div>
    </SourcesProvider>
  );
}
