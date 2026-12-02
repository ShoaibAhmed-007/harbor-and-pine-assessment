import type { AppEnv } from "@/lib/env";
import { UPLOAD_LIMITS, type FileRejection, type RejectionCode } from "@/lib/shared/admin";
import { RESERVED_KEY } from "./apply";
import { parseSopMarkdown, type ParsedDocument } from "./parse";

// M3 upload validation (SPEC M3 task 2 and A5 steps 1 and 2). Pure: no database, no network. Every check that can fail runs
// before anything touches the database, so a rejected batch cannot change any data.

export interface UploadInput { name: string; bytes: Uint8Array }
export interface ValidatedUploads { documents: ParsedDocument[]; rejections: FileRejection[] }

const BIDI_AND_CONTROL = /[\u0000-\u001f\u007f-\u009f‎‏‪-‮⁦-⁩]/g;

// Filenames are for display and for the document-key fallback only. Strip any path, control and bidirectional-override
// characters; cap the length without splitting a surrogate pair. The key and title come from the content.
export function sanitizeFilename(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? "";
  const cleaned = base.replace(BIDI_AND_CONTROL, "").normalize("NFC").trim();
  const chars = Array.from(cleaned);
  const out = chars.length > 120 ? chars.slice(0, 117).join("") + "..." : cleaned;
  return out || "unnamed.md";
}

// Strict UTF-8: malformed sequences are an error, never silently replaced.
export function decodeUtf8Strict(bytes: Uint8Array): { ok: true; text: string } | { ok: false } {
  try { return { ok: true, text: new TextDecoder("utf-8", { fatal: true }).decode(bytes) }; }
  catch { return { ok: false }; }
}

// A JavaScript string can carry lone surrogates (for example from a JSON body); they have no UTF-8 encoding.
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
export function textToUploadBytes(text: string): { ok: true; bytes: Uint8Array } | { ok: false } {
  if (LONE_SURROGATE.test(text)) return { ok: false };
  return { ok: true, bytes: new TextEncoder().encode(text) };
}

const reject = (filename: string, code: RejectionCode, message: string): FileRejection => ({ filename, code, message });
const kb = (n: number) => `${Math.round(n / 1024)} KB`;

function mapParseError(filename: string, error: string): FileRejection {
  if (error === "missing H1") return reject(filename, "missing_h1", "The document has no H1 title line (for example '# SOP 05: Title').");
  if (error === "no '##' section") return reject(filename, "no_sections", "The document has no '##' section.");
  if (error.startsWith("more than")) return reject(filename, "too_many_sections", `The document has more than ${UPLOAD_LIMITS.maxSections} sections.`);
  return reject(filename, "parse_error", `The document could not be parsed cleanly: ${error}`);
}

export interface ValidateOptions { expectedKey?: string }

// Validates a batch. A file is kept only if it passes every check; the caller treats any rejection as "commit nothing".
export function validateUploads(inputs: UploadInput[], env: AppEnv, opts: ValidateOptions = {}): ValidatedUploads {
  const rejections: FileRejection[] = [];
  if (!inputs.length) {
    return { documents: [], rejections: [reject("(no files)", "no_files", "Choose at least one Markdown (.md) file.")] };
  }
  const total = inputs.reduce((n, f) => n + f.bytes.byteLength, 0);
  if (total > UPLOAD_LIMITS.maxTotalBytes) {
    return { documents: [], rejections: [reject("(all files)", "total_too_large",
      `The files total ${kb(total)}; the limit is ${kb(UPLOAD_LIMITS.maxTotalBytes)} per upload. Nothing was changed.`)] };
  }

  const parsed: ParsedDocument[] = [];
  for (const input of inputs) {
    const filename = sanitizeFilename(input.name);
    if (!/\.md$/i.test(filename)) { rejections.push(reject(filename, "not_markdown", "Only Markdown (.md) files are accepted.")); continue; }
    if (input.bytes.byteLength === 0) { rejections.push(reject(filename, "empty", "The file is empty.")); continue; }
    if (input.bytes.byteLength > UPLOAD_LIMITS.maxFileBytes) {
      rejections.push(reject(filename, "too_large", `The file is ${kb(input.bytes.byteLength)}; the limit is ${kb(UPLOAD_LIMITS.maxFileBytes)} per file.`));
      continue;
    }
    if (input.bytes.includes(0)) { rejections.push(reject(filename, "nul_byte", "The file contains a NUL byte, so it is not a text file.")); continue; }
    const decoded = decodeUtf8Strict(input.bytes);
    if (!decoded.ok) { rejections.push(reject(filename, "not_utf8", "The file is not valid UTF-8 text.")); continue; }

    let doc: ParsedDocument;
    try { doc = parseSopMarkdown(decoded.text, filename); }
    catch { rejections.push(reject(filename, "parse_error", "The document could not be parsed.")); continue; }

    const before = rejections.length;
    for (const e of doc.errors) rejections.push(mapParseError(filename, e));
    if (RESERVED_KEY.test(doc.doc_key) && env === "production") {
      rejections.push(reject(filename, "reserved_key", `${doc.doc_key} is reserved for evaluation fixtures and cannot be added in production.`));
    }
    if (opts.expectedKey && doc.doc_key !== opts.expectedKey) {
      rejections.push(reject(filename, "key_mismatch",
        `This text identifies the document as ${doc.doc_key}, but you are editing ${opts.expectedKey}. Keep the H1 title "SOP NN" unchanged, or upload it as a separate document.`));
    }
    if (rejections.length === before) parsed.push(doc);
  }

  // Two files for the same document key in one batch are ambiguous: reject both rather than guess a winner.
  const byKey = new Map<string, ParsedDocument[]>();
  for (const d of parsed) byKey.set(d.doc_key, [...(byKey.get(d.doc_key) ?? []), d]);
  const documents: ParsedDocument[] = [];
  for (const [key, group] of byKey) {
    if (group.length > 1) {
      for (const d of group) rejections.push(reject(d.source_filename, "duplicate_key", `More than one file in this upload is ${key}. Upload one file per document.`));
    } else documents.push(group[0]);
  }
  return { documents, rejections };
}
