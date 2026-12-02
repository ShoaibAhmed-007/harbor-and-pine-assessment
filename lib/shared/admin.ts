// Client-safe types and constants for the M3 admin area (SPEC M3). Shared by the admin API routes and the admin UI, so
// it imports nothing from the server-only modules.

export const UPLOAD_LIMITS = {
  maxFileBytes: 512 * 1024,          // each file at most 512 KB
  maxTotalBytes: 4 * 1024 * 1024,    // total at most 4 MB (under Vercel's 4.5 MB request-body limit)
  maxSections: 200,
} as const;

export type RejectionCode =
  | "no_files" | "not_markdown" | "empty" | "too_large" | "total_too_large" | "nul_byte" | "not_utf8"
  | "missing_h1" | "no_sections" | "too_many_sections" | "reserved_key" | "duplicate_key" | "key_mismatch" | "parse_error";

export interface FileRejection { filename: string; code: RejectionCode; message: string }

export type DocChange = "added" | "changed" | "unchanged";
export interface SectionDiff { added: string[]; changed: string[]; removed: string[] }
export interface PreviewSection { key: string; part: number; heading: string | null; numbering: string | null; depth: number }

export interface PreviewDocument {
  filename: string; doc_key: string; title: string; owner: string | null; last_reviewed: string | null;
  change: DocChange; previous_version: number | null; section_count: number; sections: PreviewSection[];
  warnings: string[]; section_diff: SectionDiff | null; content_hash: string;
}

// can_commit is false when anything was rejected: a batch with a rejected file changes nothing at all.
export interface PreviewResult {
  documents: PreviewDocument[]; rejections: FileRejection[];
  counts: { added: number; changed: number; unchanged: number };
  token: string | null; can_commit: boolean;
}

export interface CommitResult {
  run_id: string | null; added: string[]; changed: string[]; unchanged: string[]; removed: string[];
  embedded: number; reused: number; warnings: string[];
}

export interface AdminDocumentRow {
  doc_key: string; title: string; owner: string | null; last_reviewed: string | null; version: number;
  section_count: number; status: "active" | "superseded" | "deleted"; updated_at: string; source_filename: string | null;
}
export interface AdminVersionRow {
  id: string; version: number; status: "active" | "superseded" | "deleted"; content_hash: string;
  source_filename: string | null; section_count: number; created_at: string; superseded_at: string | null;
  created_by_email: string | null;
}
export interface AdminDocumentDetail {
  doc_key: string; title: string; status: "active" | "superseded" | "deleted"; latest_version: number;
  raw_markdown: string; source_filename: string | null; versions: AdminVersionRow[];
}
export interface AdminRunRow {
  id: string; source: "folder" | "upload" | "editor" | "delete"; status: "applied" | "rejected" | "no_changes";
  created_at: string; admin_email: string | null; added: number; changed: number; removed: number;
  embedded: number; reused: number; unchanged: string[]; warnings: string[];
}

// ---- Admin call log (SPEC A10 "Logging" and M4 task 2: the last 100 calls) ----
// Only verified-safe metadata is ever sent to the browser: the server rebuilds `retrieval` from an allowlist (see
// lib/admin/call-log.ts), so prompts, answer text, provider errors and any unexpected field never reach the page.
export const CALL_LOG_LIMIT = 100;
export interface CallRetrievalResult {
  section_key: string; rrf: number | null; vec_rank: number | null; fts_rank: number | null;
  cosine: number | null; lex_cov: number | null; via_xref: boolean;
}
export interface CallRetrieval {
  gate: { low_confidence: boolean | null; top_cosine: number | null; max_lex_cov: number | null; min_sim: number | null; abstain_max_lex_cov: number | null } | null;
  results: CallRetrievalResult[]; tier2_reason: string | null; drops: Record<string, number>;
  ask_fallback: boolean | null; status: "answered" | "partial" | "not_covered" | null;
}
export interface AdminCallRow {
  id: string; created_at: string;
  user_ref: string | null;               // first 8 characters of the user id: enough to correlate calls, no email or name
  purpose: "rewrite" | "answer" | "entailment" | "embedding"; tier: number | null; model: string;
  prompt_tokens: number | null; completion_tokens: number | null; latency_ms: number | null;
  retrieval: CallRetrieval | null;
}
