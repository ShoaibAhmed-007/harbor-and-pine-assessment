"use client";

import Link from "next/link";
import { useState } from "react";
import CallsPanel from "./CallsPanel";
import DocumentsPanel from "./DocumentsPanel";
import EditorPanel from "./EditorPanel";
import RunsPanel from "./RunsPanel";
import UploadPanel from "./UploadPanel";

type Tab = "documents" | "upload" | "runs" | "calls";
const TABS: { id: Tab; label: string }[] = [{ id: "documents", label: "Documents" }, { id: "upload", label: "Upload" }, { id: "runs", label: "Ingestion runs" }, { id: "calls", label: "Call log" }];

// Admin area shell (SPEC A11 and M3). Authorization is enforced by the server (page guard and requireAdmin on every API route).
export default function AdminApp({ email }: { email: string }) {
  const [tab, setTab] = useState<Tab>("documents");
  const [editKey, setEditKey] = useState<string | null>(null);
  const [refresh, setRefresh] = useState(0);
  const changed = () => setRefresh((n) => n + 1);
  return (
    <div className="mx-auto w-full max-w-6xl flex-1 px-3 py-4">
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-300 pb-3">
        <h1 className="text-lg font-semibold">SOP administration</h1>
        <div className="flex items-center gap-3 text-sm">
          <span className="max-w-[14rem] truncate text-slate-700" title={email}>{email}</span>
          <Link href="/" className="rounded border border-slate-400 px-3 py-1.5 hover:bg-slate-100 focus-visible:outline-2 focus-visible:outline-[var(--navy)]">Back to chat</Link>
        </div>
      </header>
      <nav aria-label="Admin sections" className="mt-3 flex gap-1">
        {TABS.map((t) => (
          <button key={t.id} type="button" onClick={() => setTab(t.id)} aria-current={tab === t.id ? "page" : undefined}
            className={`min-h-10 rounded px-4 py-2 text-sm font-medium focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--navy)] ${tab === t.id ? "bg-[var(--navy)] text-white" : "border border-slate-300 bg-white hover:bg-slate-100"}`}>
            {t.label}
          </button>
        ))}
      </nav>
      <main className="mt-4 space-y-4">
        <h2 className="text-base font-semibold">{TABS.find((t) => t.id === tab)?.label}</h2>
        {tab === "documents" && (
          <>
            {editKey && <EditorPanel key={editKey} docKey={editKey} onClose={() => setEditKey(null)} onSaved={changed} />}
            <DocumentsPanel refreshKey={refresh} onEdit={(k) => setEditKey(k)} onChanged={changed} />
          </>
        )}
        {tab === "upload" && <UploadPanel onCommitted={changed} />}
        {tab === "runs" && <RunsPanel refreshKey={refresh} />}
        {tab === "calls" && <CallsPanel />}
      </main>
    </div>
  );
}
