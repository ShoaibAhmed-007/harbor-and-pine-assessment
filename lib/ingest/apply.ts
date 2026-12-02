import type { SupabaseClient } from "@supabase/supabase-js";
import type { AppEnv } from "@/lib/env";
import type { Embedder } from "./embed";
import type { ParsedDocument } from "./parse";

// A5 ingestion: plan (diff against latest versions), embed only new embed_hashes, apply in one transaction.

export const RESERVED_KEY = /^SOP9\d$/;

export type IngestSummary = {
  added: string[]; changed: string[]; unchanged: string[]; removed: string[];
  warnings: string[]; errors: string[]; embedded: number; reused: number; run_id?: string;
  section_diff: Record<string, { added: string[]; changed: string[]; removed: string[] }>;
};

type LatestDoc = { id: string; doc_key: string; version: number; status: string; content_hash: string };

export async function planIngestion(admin: SupabaseClient, docs: ParsedDocument[], env: AppEnv) {
  const summary: IngestSummary = { added: [], changed: [], unchanged: [], removed: [], warnings: [], errors: [],
    embedded: 0, reused: 0, section_diff: {} };
  const seen = new Set<string>();
  for (const d of docs) {
    if (seen.has(d.doc_key)) summary.errors.push(`${d.source_filename}: duplicate document key ${d.doc_key} in this batch`);
    seen.add(d.doc_key);
    if (RESERVED_KEY.test(d.doc_key) && env === "production") {
      summary.errors.push(`${d.source_filename}: ${d.doc_key} is reserved for evaluation fixtures`);
    }
    d.errors.forEach((e) => summary.errors.push(`${d.source_filename}: ${e}`));
    d.warnings.forEach((w) => summary.warnings.push(`${d.source_filename}: ${w}`));
  }
  const keys = docs.map((d) => d.doc_key);
  const { data: rows, error } = await admin.from("sop_documents")
    .select("id, doc_key, version, status, content_hash").in("doc_key", keys.length ? keys : ["-"])
    .order("version", { ascending: false });
  if (error) throw new Error(`planIngestion: ${error.message}`);
  const latest = new Map<string, LatestDoc>();
  for (const r of rows as LatestDoc[]) if (!latest.has(r.doc_key)) latest.set(r.doc_key, r);

  const toWrite: ParsedDocument[] = [];
  for (const d of docs) {
    const prev = latest.get(d.doc_key);
    if (prev && prev.status === "active" && prev.content_hash === d.content_hash) summary.unchanged.push(d.doc_key);
    else { (prev ? summary.changed : summary.added).push(d.doc_key); toWrite.push(d); }
  }

  // Section-level diff and embedding reuse against the latest version of each changed document.
  const prevIds = toWrite.map((d) => latest.get(d.doc_key)?.id).filter(Boolean) as string[];
  const prevSections = new Map<string, { section_key: string; content_hash: string; embed_hash: string; embedding: unknown }[]>();
  if (prevIds.length) {
    const { data, error: e2 } = await admin.from("sop_sections")
      .select("document_id, section_key, content_hash, embed_hash, embedding").in("document_id", prevIds);
    if (e2) throw new Error(`planIngestion sections: ${e2.message}`);
    for (const s of data ?? []) {
      const list = prevSections.get(s.document_id) ?? [];
      list.push(s);
      prevSections.set(s.document_id, list);
    }
  }
  const reuse = new Map<string, unknown>();
  for (const d of toWrite) {
    const prev = prevSections.get(latest.get(d.doc_key)?.id ?? "") ?? [];
    prev.forEach((s) => s.embedding && reuse.set(s.embed_hash, s.embedding));
    const prevByKey = new Map(prev.map((s) => [s.section_key, s]));
    const nextKeys = new Set(d.sections.map((s) => s.section_key));
    summary.section_diff[d.doc_key] = {
      added: d.sections.filter((s) => !prevByKey.has(s.section_key)).map((s) => s.section_key),
      changed: d.sections.filter((s) => prevByKey.has(s.section_key) && prevByKey.get(s.section_key)!.content_hash !== s.content_hash).map((s) => s.section_key),
      removed: prev.filter((s) => !nextKeys.has(s.section_key)).map((s) => s.section_key),
    };
  }
  return { summary, toWrite, reuse };
}

export async function applyIngestion(
  admin: SupabaseClient,
  docs: ParsedDocument[],
  opts: { env: AppEnv; embedder: Embedder; source: "folder" | "upload" | "editor"; adminId?: string | null;
          deletes?: string[]; dryRun?: boolean },
): Promise<IngestSummary> {
  if (opts.env === "production" && opts.embedder.model === "fake-deterministic") {
    throw new Error("fake embeddings are not allowed in production");
  }
  const { summary, toWrite, reuse } = await planIngestion(admin, docs, opts.env);
  summary.removed = opts.deletes ?? [];
  if (summary.errors.length || opts.dryRun) return summary;
  if (!toWrite.length && !summary.removed.length) return summary;

  const pending = toWrite.flatMap((d) => d.sections).filter((s) => !reuse.has(s.embed_hash));
  const unique = [...new Map(pending.map((s) => [s.embed_hash, s.embed_text])).entries()];
  const vectors = unique.length ? await opts.embedder.embed(unique.map(([, t]) => t)) : [];
  unique.forEach(([h], i) => reuse.set(h, vectors[i]));
  summary.embedded = unique.length;
  summary.reused = toWrite.flatMap((d) => d.sections).length - pending.length;

  const payload = {
    admin_id: opts.adminId ?? null,
    source: opts.source,
    deletes: opts.deletes ?? [],
    summary: { unchanged: summary.unchanged, warnings: summary.warnings, embedded: summary.embedded,
               reused: summary.reused, embedding_model: opts.embedder.model },
    documents: toWrite.map((d) => ({
      doc_key: d.doc_key, number: d.number, title: d.title, owner: d.owner, applies_to: d.applies_to,
      last_reviewed: d.last_reviewed, metadata: d.metadata, source_filename: d.source_filename,
      content_hash: d.content_hash, raw_markdown: d.raw_markdown,
      sections: d.sections.map((s) => ({ ...s, embedding: reuse.get(s.embed_hash) })),
    })),
  };
  const { data, error } = await admin.rpc("apply_ingestion", { payload });
  if (error) throw new Error(`apply_ingestion: ${error.message}`);
  summary.run_id = (data as { run_id: string }).run_id;
  return summary;
}

export async function softDelete(admin: SupabaseClient, docKeys: string[], adminId?: string | null) {
  const { data, error } = await admin.rpc("apply_ingestion",
    { payload: { admin_id: adminId ?? null, source: "delete", deletes: docKeys } });
  if (error) throw new Error(`soft delete: ${error.message}`);
  return data as { removed: number; run_id: string };
}
