import { createHash } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { AppEnv } from "@/lib/env";
import type { PreviewDocument, PreviewResult } from "@/lib/shared/admin";
import { planIngestion } from "./apply";
import type { ParsedDocument } from "./parse";
import type { ValidatedUploads } from "./upload";

// M3 preview (SPEC M3 task 2): parse, hash and diff against the latest stored versions. Read-only: it never embeds and never writes.

// Binds a commit to the content that was previewed: sha256 over the sorted "doc_key:content_hash" lines.
export function previewToken(docs: Pick<ParsedDocument, "doc_key" | "content_hash">[]): string {
  const lines = docs.map((d) => `${d.doc_key}:${d.content_hash}`).sort().join("\n");
  return createHash("sha256").update(lines, "utf8").digest("hex");
}

// Editor warnings beyond the parser's own (duplicate keys and un-numbered '##' headings): un-numbered '###' headings.
export function structureWarnings(doc: ParsedDocument): string[] {
  const out = [...doc.warnings];
  for (const s of doc.sections) {
    if (s.depth === 2 && s.numbering === null && s.part === 1) out.push(`'###' heading without numbering: ${s.heading ?? s.section_key}`);
  }
  return out;
}

export async function buildPreview(admin: SupabaseClient, validated: ValidatedUploads, env: AppEnv): Promise<PreviewResult> {
  const { documents, rejections } = validated;
  const counts = { added: 0, changed: 0, unchanged: 0 };
  if (!documents.length) return { documents: [], rejections, counts, token: null, can_commit: false };

  const { summary } = await planIngestion(admin, documents, env);
  const added = new Set(summary.added), changed = new Set(summary.changed);
  // Previous versions, for display only.
  const { data: rows } = await admin.from("sop_documents").select("doc_key, version")
    .in("doc_key", documents.map((d) => d.doc_key)).order("version", { ascending: false });
  const prev = new Map<string, number>();
  for (const r of (rows ?? []) as { doc_key: string; version: number }[]) if (!prev.has(r.doc_key)) prev.set(r.doc_key, r.version);

  const out: PreviewDocument[] = documents.map((d) => {
    const change = added.has(d.doc_key) ? "added" : changed.has(d.doc_key) ? "changed" : "unchanged";
    counts[change]++;
    return {
      filename: d.source_filename, doc_key: d.doc_key, title: d.title, owner: d.owner, last_reviewed: d.last_reviewed,
      change, previous_version: prev.get(d.doc_key) ?? null, section_count: d.sections.length,
      sections: d.sections.map((s) => ({ key: s.section_key, part: s.part, heading: s.heading, numbering: s.numbering, depth: s.depth })),
      warnings: structureWarnings(d), section_diff: change === "unchanged" ? null : summary.section_diff[d.doc_key] ?? null,
      content_hash: d.content_hash,
    };
  });
  return { documents: out, rejections, counts, token: previewToken(documents), can_commit: rejections.length === 0 };
}
