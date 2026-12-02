import type { AdminCallRow, AdminDocumentDetail, AdminDocumentRow, AdminRunRow, CommitResult, FileRejection, PreviewResult } from "@/lib/shared/admin";

// Browser-side client for the admin API. The browser only sends files or text and renders what the server returns; every
// authorization and validation decision is made on the server.
export class AdminApiError extends Error {
  constructor(public readonly status: number, public readonly code: string, message: string,
    public readonly rejections: FileRejection[] = [], public readonly retryAfter?: number) {
    super(message); this.name = "AdminApiError";
  }
}
export const NETWORK_MESSAGE = "Could not reach the server. Check your connection and try again.";

async function call<T>(path: string, init: RequestInit = {}): Promise<T> {
  let res: Response;
  try { res = await fetch(path, { ...init, headers: { Accept: "application/json", ...init.headers }, signal: AbortSignal.timeout(90_000) }); }
  catch { throw new AdminApiError(0, "network", NETWORK_MESSAGE); }
  let body: Record<string, unknown> | null = null;
  try { body = (await res.json()) as Record<string, unknown>; } catch { body = null; }
  if (!res.ok) {
    throw new AdminApiError(res.status, typeof body?.error === "string" ? body.error : "error",
      typeof body?.message === "string" ? body.message : res.status === 403 ? "You do not have access to this." : "Something went wrong. Please try again.",
      Array.isArray(body?.rejections) ? (body.rejections as FileRejection[]) : [],
      typeof body?.retry_after === "number" ? body.retry_after : Number(res.headers.get("Retry-After")) || undefined);
  }
  return body as T;
}

const filesForm = (files: File[], token?: string) => {
  const fd = new FormData();
  files.forEach((f) => fd.append("files", f, f.name));
  if (token) fd.append("token", token);
  return fd;
};
const jsonInit = (body: unknown): RequestInit => ({ method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

export const adminApi = {
  documents: () => call<{ documents: AdminDocumentRow[] }>("/api/admin/documents").then((r) => r.documents),
  document: (key: string) => call<{ document: AdminDocumentDetail }>(`/api/admin/documents/${encodeURIComponent(key)}`).then((r) => r.document),
  runs: () => call<{ runs: AdminRunRow[] }>("/api/admin/runs").then((r) => r.runs),
  calls: () => call<{ calls: AdminCallRow[] }>("/api/admin/calls").then((r) => r.calls),
  previewFiles: (files: File[]) => call<PreviewResult>("/api/admin/preview", { method: "POST", body: filesForm(files) }),
  commitFiles: (files: File[], token: string) => call<CommitResult>("/api/admin/commit", { method: "POST", body: filesForm(files, token) }),
  previewEditor: (docKey: string, filename: string | null, markdown: string) =>
    call<PreviewResult>("/api/admin/preview", jsonInit({ doc_key: docKey, filename: filename ?? undefined, markdown })),
  commitEditor: (docKey: string, filename: string | null, markdown: string, token: string) =>
    call<CommitResult>("/api/admin/commit", jsonInit({ doc_key: docKey, filename: filename ?? undefined, markdown, token })),
  deleteDocument: (key: string) =>
    call<{ doc_key: string; run_id: string }>(`/api/admin/documents/${encodeURIComponent(key)}/delete`, jsonInit({ confirm_key: key })),
};
