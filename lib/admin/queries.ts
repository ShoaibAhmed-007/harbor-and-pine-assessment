import type { SupabaseClient } from "@supabase/supabase-js";
import { CALL_LOG_LIMIT, type AdminCallRow, type AdminDocumentDetail, type AdminDocumentRow, type AdminRunRow, type AdminVersionRow } from "@/lib/shared/admin";
import { toCallRow, type CallRow } from "./call-log";

// Admin read queries. They take the USER-SCOPED client, so RLS (is_admin()) decides what is visible: a non-admin gets nothing
// even if a route forgot its guard. The secret-key client is never used for reads.

type DocRow = { id: string; doc_key: string; title: string; owner: string | null; last_reviewed: string | null; version: number;
  status: AdminDocumentRow["status"]; source_filename: string | null; created_at: string; superseded_at: string | null;
  content_hash?: string; created_by?: string | null };

async function sectionCounts(supabase: SupabaseClient, ids: string[]): Promise<Map<string, number>> {
  const counts = await Promise.all(ids.map(async (id) => {
    const r = await supabase.from("sop_sections").select("id", { count: "exact", head: true }).eq("document_id", id);
    if (r.error) throw new Error("reading section counts failed");
    return [id, r.count ?? 0] as const;
  }));
  return new Map(counts);
}

async function emailsFor(supabase: SupabaseClient, ids: (string | null | undefined)[]): Promise<Map<string, string | null>> {
  const unique = [...new Set(ids.filter((x): x is string => Boolean(x)))];
  const out = new Map<string, string | null>();
  if (!unique.length) return out;
  const r = await supabase.from("profiles").select("id, email").in("id", unique);
  if (r.error) throw new Error("reading profiles failed");
  for (const p of (r.data ?? []) as { id: string; email: string | null }[]) out.set(p.id, p.email);
  return out;
}

// SPEC M3 task 1: SOP, title, owner, last reviewed, version, section count, status, updated. One row per document key:
// its latest version, whatever that version's status (a deleted document stays listed so it can be re-added).
export async function listDocuments(supabase: SupabaseClient): Promise<AdminDocumentRow[]> {
  const r = await supabase.from("sop_documents")
    .select("id, doc_key, title, owner, last_reviewed, version, status, source_filename, created_at, superseded_at")
    .order("doc_key", { ascending: true }).order("version", { ascending: false });
  if (r.error) throw new Error("reading documents failed");
  const latest = new Map<string, DocRow>();
  for (const d of (r.data ?? []) as DocRow[]) if (!latest.has(d.doc_key)) latest.set(d.doc_key, d);
  const rows = [...latest.values()];
  const counts = await sectionCounts(supabase, rows.map((d) => d.id));
  return rows.map((d) => ({
    doc_key: d.doc_key, title: d.title, owner: d.owner, last_reviewed: d.last_reviewed, version: d.version,
    section_count: counts.get(d.id) ?? 0, status: d.status, source_filename: d.source_filename,
    updated_at: d.status === "deleted" ? d.superseded_at ?? d.created_at : d.created_at,
  }));
}

// Version history of one document plus the latest version's Markdown for the editor. Null when the key is unknown.
export async function getDocumentDetail(supabase: SupabaseClient, docKey: string): Promise<AdminDocumentDetail | null> {
  const r = await supabase.from("sop_documents")
    .select("id, doc_key, title, version, status, content_hash, source_filename, created_at, superseded_at, created_by")
    .eq("doc_key", docKey).order("version", { ascending: false });
  if (r.error) throw new Error("reading versions failed");
  const rows = (r.data ?? []) as DocRow[];
  if (!rows.length) return null;
  const [counts, emails, md] = await Promise.all([
    sectionCounts(supabase, rows.map((d) => d.id)),
    emailsFor(supabase, rows.map((d) => d.created_by)),
    supabase.from("sop_documents").select("raw_markdown").eq("id", rows[0].id).single(),
  ]);
  if (md.error || !md.data) throw new Error("reading document text failed");
  const versions: AdminVersionRow[] = rows.map((d) => ({
    id: d.id, version: d.version, status: d.status, content_hash: d.content_hash ?? "", source_filename: d.source_filename,
    section_count: counts.get(d.id) ?? 0, created_at: d.created_at, superseded_at: d.superseded_at,
    created_by_email: d.created_by ? emails.get(d.created_by) ?? null : null,
  }));
  return { doc_key: docKey, title: rows[0].title, status: rows[0].status, latest_version: rows[0].version,
    raw_markdown: (md.data as { raw_markdown: string }).raw_markdown, source_filename: rows[0].source_filename, versions };
}

export const RUNS_LIMIT = 50;

export async function listRuns(supabase: SupabaseClient): Promise<AdminRunRow[]> {
  const r = await supabase.from("ingestion_runs").select("id, admin_id, source, status, summary, created_at")
    .order("created_at", { ascending: false }).limit(RUNS_LIMIT);
  if (r.error) throw new Error("reading ingestion runs failed");
  const rows = (r.data ?? []) as { id: string; admin_id: string | null; source: AdminRunRow["source"]; status: AdminRunRow["status"];
    summary: Record<string, unknown> | null; created_at: string }[];
  const emails = await emailsFor(supabase, rows.map((x) => x.admin_id));
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);
  const strs = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
  return rows.map((x) => ({
    id: x.id, source: x.source, status: x.status, created_at: x.created_at,
    admin_email: x.admin_id ? emails.get(x.admin_id) ?? null : null,
    added: num(x.summary?.added), changed: num(x.summary?.changed), removed: num(x.summary?.removed),
    embedded: num(x.summary?.embedded), reused: num(x.summary?.reused),
    unchanged: strs(x.summary?.unchanged), warnings: strs(x.summary?.warnings),
  }));
}

// SPEC A10 "Logging" / M4 task 2: the last 100 calls, newest first. USER-SCOPED client only: RLS (llm_calls_select: own rows or
// is_admin()) decides what is visible, so a non-admin could never read other users' calls through this function either.
// message_id, prompts, answers and errors are not selected (the table has no error column); `retrieval` is sanitized.
export async function listCalls(supabase: SupabaseClient): Promise<AdminCallRow[]> {
  const r = await supabase.from("llm_calls")
    .select("id, user_id, purpose, tier, model, prompt_tokens, completion_tokens, latency_ms, retrieval, created_at")
    .order("created_at", { ascending: false }).limit(CALL_LOG_LIMIT);
  if (r.error) throw new Error("reading call log failed");
  return ((r.data ?? []) as CallRow[]).flatMap((x) => { const row = toCallRow(x); return row ? [row] : []; });
}
