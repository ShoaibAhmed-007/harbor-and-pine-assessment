import type { SupabaseClient } from "@supabase/supabase-js";
import type { AppEnv } from "@/lib/env";
import type { CommitResult, FileRejection } from "@/lib/shared/admin";
import { applyIngestion, softDelete } from "./apply";
import type { Embedder } from "./embed";
import { previewToken } from "./preview";
import type { ValidatedUploads } from "./upload";

// M3 commit and soft delete. Both receive their clients from the caller, so this module never imports the secret-key client.

export class IngestRejected extends Error {
  constructor(public rejections: FileRejection[]) { super("ingestion rejected"); this.name = "IngestRejected"; }
}
export class PreviewMismatch extends Error {
  constructor() { super("content differs from the previewed content"); this.name = "PreviewMismatch"; }
}
export class DocumentNotFound extends Error {
  constructor() { super("document not found"); this.name = "DocumentNotFound"; }
}
export class DocumentNotActive extends Error {
  constructor(public status: string) { super(`document is ${status}`); this.name = "DocumentNotActive"; }
}

// Commits an already validated batch. Refuses (before any database call) if anything was rejected or if the content no longer
// matches the previewed token. applyIngestion re-plans against the stored versions at commit time and applies in one transaction.
export async function commitUploads(admin: SupabaseClient, validated: ValidatedUploads,
  opts: { env: AppEnv; embedder: Embedder; adminId: string; source: "upload" | "editor"; token: string }): Promise<CommitResult> {
  if (validated.rejections.length || !validated.documents.length) throw new IngestRejected(validated.rejections);
  if (previewToken(validated.documents) !== opts.token) throw new PreviewMismatch();
  const s = await applyIngestion(admin, validated.documents, { env: opts.env, embedder: opts.embedder, source: opts.source, adminId: opts.adminId });
  if (s.errors.length) throw new IngestRejected(s.errors.map((message) => ({ filename: "(batch)", code: "parse_error" as const, message })));
  return { run_id: s.run_id ?? null, added: s.added, changed: s.changed, unchanged: s.unchanged, removed: [],
    embedded: s.embedded, reused: s.reused, warnings: s.warnings };
}

// Explicit soft delete (A5 step 6): status deleted, sections inactive, history kept. Only an active document can be deleted.
export async function softDeleteDocument(admin: SupabaseClient, docKey: string, adminId: string): Promise<{ run_id: string }> {
  const { data, error } = await admin.from("sop_documents").select("status").eq("doc_key", docKey)
    .order("version", { ascending: false }).limit(1);
  if (error) throw new Error("soft delete lookup failed");
  const latest = (data ?? [])[0] as { status: string } | undefined;
  if (!latest) throw new DocumentNotFound();
  if (latest.status !== "active") throw new DocumentNotActive(latest.status);
  const r = await softDelete(admin, [docKey], adminId);
  return { run_id: r.run_id };
}
