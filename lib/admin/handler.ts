import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import { apiError, apiJson, defaultLogger, errLabel, type Logger } from "@/lib/api/http";
import type { AppEnv } from "@/lib/env";
import { ConfigError } from "@/lib/chat/handler";
import { RateLimitUnavailable, checkAdminCommitRateLimit } from "@/lib/chat/ratelimit";
import { DocumentNotActive, DocumentNotFound, IngestRejected, PreviewMismatch, commitUploads, softDeleteDocument } from "@/lib/ingest/admin-ops";
import type { Embedder } from "@/lib/ingest/embed";
import { buildPreview } from "@/lib/ingest/preview";
import { textToUploadBytes, validateUploads, type UploadInput } from "@/lib/ingest/upload";
import { GENERIC_ERROR, rateLimitMessage } from "@/lib/shared/strings";
import { UPLOAD_LIMITS } from "@/lib/shared/admin";
import { getDocumentDetail, listCalls, listDocuments, listRuns } from "./queries";

// Admin API logic with injected dependencies (the same pattern as lib/chat/handler.ts). The route files under app/api/admin
// wire the real ones in app/api/admin/deps.ts, which is the only place the secret-key client is created for these routes.
// Order everywhere: authenticate (requireAdmin: 401/403) -> read and bound the body -> configuration -> validation -> rate limit
// (commits and deletes only) -> work. Nothing is changed unless every step succeeds.

export interface AdminDeps {
  authenticate(): Promise<{ user: { id: string }; supabase: SupabaseClient } | { error: Response }>;
  admin(): SupabaseClient;           // secret-key client: reads for the diff, apply_ingestion, rate limiting
  embedder(): Embedder;
  env(): AppEnv;
  commitLimit: number;
  log?: Logger;
}

const MULTIPART_OVERHEAD = 256 * 1024;
const EDITOR_BODY_CAP = UPLOAD_LIMITS.maxFileBytes * 2 + 64 * 1024;   // JSON escaping can double the size of the text
const DELETE_BODY_CAP = 4 * 1024;
export const DOC_KEY = /^[A-Za-z0-9][A-Za-z0-9._-]{0,60}$/;

const unavailable = () => apiError(503, "service_unavailable", "The service is not available right now. Please try again later.");
const failed = () => apiError(500, "internal_error", GENERIC_ERROR);
const tooLarge = () => apiError(413, "payload_too_large", `The request is too large. The limit is ${UPLOAD_LIMITS.maxTotalBytes / 1024 / 1024} MB in total and ${UPLOAD_LIMITS.maxFileBytes / 1024} KB per file.`);

// Reads a request body, stopping as soon as it exceeds the cap (memory stays bounded even without a Content-Length).
async function readCapped(request: Request, cap: number): Promise<Uint8Array | null> {
  const declared = Number(request.headers.get("content-length") ?? 0);
  if (declared > cap) return null;
  if (!request.body) return new Uint8Array();
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > cap) { await reader.cancel().catch(() => undefined); return null; }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) { out.set(c, off); off += c.byteLength; }
  return out;
}

const EditorBody = z.object({
  doc_key: z.string().regex(DOC_KEY),
  filename: z.string().max(300).optional(),
  markdown: z.string(),
  token: z.string().max(100).optional(),
}).strict();

type Submission = { source: "upload" | "editor"; inputs: UploadInput[]; expectedKey?: string; token: string | null };

// Multipart (upload: one or more files in the "files" field, plus "token") or JSON (editor: doc_key, filename, markdown, token).
async function readSubmission(request: Request): Promise<Submission | { response: Response }> {
  const type = (request.headers.get("content-type") ?? "").toLowerCase();
  if (type.startsWith("multipart/form-data")) {
    const buf = await readCapped(request, UPLOAD_LIMITS.maxTotalBytes + MULTIPART_OVERHEAD);
    if (!buf) return { response: tooLarge() };
    let form: FormData;
    try { form = await new Response(buf as BodyInit, { headers: { "content-type": request.headers.get("content-type") ?? "" } }).formData(); }
    catch { return { response: apiError(400, "invalid_request", "The upload could not be read.") }; }
    const entries = form.getAll("files");
    if (entries.some((e) => typeof e === "string")) return { response: apiError(400, "invalid_request", "The 'files' field must contain files.") };
    const inputs = await Promise.all((entries as File[]).map(async (f) => ({ name: f.name, bytes: new Uint8Array(await f.arrayBuffer()) })));
    const token = form.get("token");
    return { source: "upload", inputs, token: typeof token === "string" && token ? token : null };
  }
  if (type.startsWith("application/json")) {
    const buf = await readCapped(request, EDITOR_BODY_CAP);
    if (!buf) return { response: tooLarge() };
    let json: unknown;
    try { json = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(buf)); }
    catch { return { response: apiError(400, "invalid_json", "Request body must be valid JSON.") }; }
    const p = EditorBody.safeParse(json);
    if (!p.success) return { response: apiError(400, "invalid_request", "The request is not valid.") };
    const bytes = textToUploadBytes(p.data.markdown);
    if (!bytes.ok) {
      return { response: apiError(422, "rejected", "The text contains characters that cannot be stored. Nothing was changed.",
        { rejections: [{ filename: p.data.filename ?? `${p.data.doc_key}.md`, code: "not_utf8", message: "The text is not valid Unicode." }] }) };
    }
    return { source: "editor", inputs: [{ name: p.data.filename || `${p.data.doc_key}.md`, bytes: bytes.bytes }],
      expectedKey: p.data.doc_key, token: p.data.token ?? null };
  }
  return { response: apiError(415, "unsupported_media_type", "Content-Type must be multipart/form-data or application/json.") };
}

function config<T extends unknown[]>(log: Logger, adminId: string, pick: () => T): T | Response {
  try { return pick(); }
  catch (e) {
    log("admin.config_error", { admin_id: adminId, error: e instanceof ConfigError ? "config" : errLabel(e) });
    return unavailable();
  }
}

const guard = (deps: AdminDeps) => deps.authenticate();

// Admin writes use cookies, and multipart POSTs can be submitted by any web page, so refuse anything the browser marks as
// cross-site (Sec-Fetch-Site) or that carries an Origin other than this host. Requests with neither header (scripts, tests)
// are not browser form posts and pass; authentication and authorization still apply to them.
function crossSite(request: Request): boolean {
  const site = request.headers.get("sec-fetch-site");
  if (site && site !== "same-origin" && site !== "none") return true;
  const origin = request.headers.get("origin");
  if (!origin) return false;
  try { return new URL(origin).host !== new URL(request.url).host; } catch { return true; }
}
const crossSiteRefused = () => apiError(403, "cross_site_request", "This request must come from the admin page of this site.");

export async function handleListDocuments(deps: AdminDeps): Promise<Response> {
  const auth = await guard(deps);
  if ("error" in auth) return auth.error;
  try { return apiJson({ documents: await listDocuments(auth.supabase) }); }
  catch (e) { (deps.log ?? defaultLogger)("admin.list_documents_error", { error: errLabel(e) }); return failed(); }
}

export async function handleDocumentDetail(deps: AdminDeps, key: string): Promise<Response> {
  const auth = await guard(deps);
  if ("error" in auth) return auth.error;
  if (!DOC_KEY.test(key)) return apiError(404, "document_not_found", "Document not found.");
  try {
    const d = await getDocumentDetail(auth.supabase, key);
    return d ? apiJson({ document: d }) : apiError(404, "document_not_found", "Document not found.");
  } catch (e) { (deps.log ?? defaultLogger)("admin.document_detail_error", { error: errLabel(e) }); return failed(); }
}

export async function handleListRuns(deps: AdminDeps): Promise<Response> {
  const auth = await guard(deps);
  if ("error" in auth) return auth.error;
  try { return apiJson({ runs: await listRuns(auth.supabase) }); }
  catch (e) { (deps.log ?? defaultLogger)("admin.list_runs_error", { error: errLabel(e) }); return failed(); }
}

// Call log (SPEC M4 task 2): read-only, user-scoped client, no secret-key client and no rate limit (it writes nothing).
export async function handleListCalls(deps: AdminDeps): Promise<Response> {
  const auth = await guard(deps);
  if ("error" in auth) return auth.error;
  try { return apiJson({ calls: await listCalls(auth.supabase) }); }
  catch (e) { (deps.log ?? defaultLogger)("admin.list_calls_error", { error: errLabel(e) }); return failed(); }
}

// Preview: parse, hash, diff. Read-only and not rate limited (A10). Never embeds and never writes.
export async function handlePreview(request: Request, deps: AdminDeps): Promise<Response> {
  const log = deps.log ?? defaultLogger;
  const auth = await guard(deps);
  if ("error" in auth) return auth.error;
  if (crossSite(request)) return crossSiteRefused();
  const sub = await readSubmission(request);
  if ("response" in sub) return sub.response;
  const cfg = config(log, auth.user.id, () => [deps.admin(), deps.env()] as const);
  if (cfg instanceof Response) return cfg;
  const [admin, env] = cfg;
  try {
    const validated = validateUploads(sub.inputs, env, { expectedKey: sub.expectedKey });
    return apiJson(await buildPreview(admin, validated, env));
  } catch (e) { log("admin.preview_error", { admin_id: auth.user.id, error: errLabel(e) }); return failed(); }
}

async function limited(deps: AdminDeps, log: Logger, admin: SupabaseClient, adminId: string): Promise<Response | null> {
  try {
    const rl = await checkAdminCommitRateLimit(admin, adminId, deps.commitLimit);
    if (!rl.allowed) return apiError(429, "rate_limited", rateLimitMessage(rl.retryAfter), { retry_after: rl.retryAfter }, { "Retry-After": String(rl.retryAfter) });
    return null;
  } catch (e) {
    log("admin.rate_limit_error", { admin_id: adminId, error: e instanceof RateLimitUnavailable ? "unavailable" : errLabel(e) });
    return unavailable();
  }
}

// Commit: applies a previewed batch. Any rejection means nothing at all is changed.
export async function handleCommit(request: Request, deps: AdminDeps): Promise<Response> {
  const log = deps.log ?? defaultLogger;
  const auth = await guard(deps);
  if ("error" in auth) return auth.error;
  if (crossSite(request)) return crossSiteRefused();
  const sub = await readSubmission(request);
  if ("response" in sub) return sub.response;
  if (!sub.token) return apiError(400, "invalid_request", "Preview the changes first; the commit needs the preview token.");
  const cfg = config(log, auth.user.id, () => [deps.admin(), deps.embedder(), deps.env()] as const);
  if (cfg instanceof Response) return cfg;
  const [admin, embedder, env] = cfg;

  const validated = validateUploads(sub.inputs, env, { expectedKey: sub.expectedKey });
  if (validated.rejections.length || !validated.documents.length) {
    return apiError(422, "rejected", "One or more files were rejected. Nothing was changed.", { rejections: validated.rejections });
  }
  const blocked = await limited(deps, log, admin, auth.user.id);
  if (blocked) return blocked;
  try {
    const result = await commitUploads(admin, validated, { env, embedder, adminId: auth.user.id, source: sub.source, token: sub.token });
    log("admin.commit", { admin_id: auth.user.id, source: sub.source, added: result.added.length, changed: result.changed.length,
      unchanged: result.unchanged.length, embedded: result.embedded, reused: result.reused, run_id: result.run_id });
    return apiJson(result);
  } catch (e) {
    if (e instanceof IngestRejected) return apiError(422, "rejected", "The documents were rejected. Nothing was changed.", { rejections: e.rejections });
    if (e instanceof PreviewMismatch) return apiError(409, "preview_mismatch", "The content changed after it was previewed. Preview it again. Nothing was changed.");
    log("admin.commit_error", { admin_id: auth.user.id, error: errLabel(e) });
    // Embedding happens before the database function, so this failure changed nothing.
    if (e instanceof Error && e.message.startsWith("embedding request failed")) {
      return apiError(502, "embedding_failed", "The embedding service failed. Nothing was changed. Please try again.");
    }
    return failed();
  }
}

const DeleteBody = z.object({ confirm_key: z.string() }).strict();

// Explicit soft delete (A5 step 6). The caller must repeat the document key; history and old sections are kept.
export async function handleDelete(request: Request, deps: AdminDeps, key: string): Promise<Response> {
  const log = deps.log ?? defaultLogger;
  const auth = await guard(deps);
  if ("error" in auth) return auth.error;
  if (crossSite(request)) return crossSiteRefused();
  if (!DOC_KEY.test(key)) return apiError(404, "document_not_found", "Document not found.");
  const buf = await readCapped(request, DELETE_BODY_CAP);
  let body: z.infer<typeof DeleteBody> | null = null;
  if (buf) { try { const p = DeleteBody.safeParse(JSON.parse(new TextDecoder().decode(buf))); if (p.success) body = p.data; } catch { /* handled below */ } }
  if (!body || body.confirm_key !== key) return apiError(400, "confirmation_required", "Deleting needs explicit confirmation: repeat the document key.");
  const cfg = config(log, auth.user.id, () => [deps.admin()] as const);
  if (cfg instanceof Response) return cfg;
  const [admin] = cfg;
  const blocked = await limited(deps, log, admin, auth.user.id);
  if (blocked) return blocked;
  try {
    const r = await softDeleteDocument(admin, key, auth.user.id);
    log("admin.delete", { admin_id: auth.user.id, doc_key: key, run_id: r.run_id });
    return apiJson({ doc_key: key, run_id: r.run_id });
  } catch (e) {
    if (e instanceof DocumentNotFound) return apiError(404, "document_not_found", "Document not found.");
    if (e instanceof DocumentNotActive) return apiError(409, "document_not_active", `This document is already ${e.status}.`);
    log("admin.delete_error", { admin_id: auth.user.id, error: errLabel(e) });
    return failed();
  }
}
