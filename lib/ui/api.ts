import type { LibraryDocument, LibraryList, SourceInfo, UiMessage, UiSession } from "@/lib/shared/types";

// Browser-side client for the EXISTING authenticated API (plus the read-only /api/sources). The browser never talks to
// OpenAI or to the secret-key client; it only sends the user's question and renders what the server returns.
export class ApiError extends Error {
  constructor(public readonly status: number, public readonly code: string, message: string,
    public readonly extra: { retryAfter?: number; sessionId?: string; userMessageId?: string } = {}) {
    super(message); this.name = "ApiError";
  }
  get isRateLimit() { return this.status === 429; }
  get isUnauthorized() { return this.status === 401; }
  // The server persisted an `error` turn (502/504) or accepted the question but failed afterwards (500 with ids).
  get serverRecordedTurn() { return Boolean(this.extra.sessionId); }
}

// UI chrome for conditions the server cannot describe (it was never reached).
export const NETWORK_MESSAGE = "Could not reach the server. Check your connection and try again.";
export const CLIENT_TIMEOUT_MESSAGE = "The request took too long. Please try again.";
export const CLIENT_TIMEOUT_MS = 125_000;   // above the server's 120 s maxDuration

async function request<T>(path: string, init: RequestInit = {}, timeoutMs = 30_000, fetchImpl: typeof fetch = fetch): Promise<T> {
  let res: Response;
  try {
    res = await fetchImpl(path, { ...init, headers: { Accept: "application/json", ...(init.body ? { "Content-Type": "application/json" } : {}), ...init.headers },
      signal: AbortSignal.timeout(timeoutMs) });
  } catch (e) {
    const timedOut = e instanceof DOMException && (e.name === "TimeoutError" || e.name === "AbortError");
    throw new ApiError(0, timedOut ? "client_timeout" : "network", timedOut ? CLIENT_TIMEOUT_MESSAGE : NETWORK_MESSAGE);
  }
  if (res.status === 204) return undefined as T;
  let body: Record<string, unknown> | null = null;
  try { body = (await res.json()) as Record<string, unknown>; } catch { body = null; }
  if (!res.ok) {
    const code = typeof body?.error === "string" ? body.error : "error";
    const message = typeof body?.message === "string" ? body.message : "Something went wrong. Please try again.";
    throw new ApiError(res.status, code, message, {
      retryAfter: typeof body?.retry_after === "number" ? body.retry_after : Number(res.headers.get("Retry-After")) || undefined,
      sessionId: typeof body?.session_id === "string" ? body.session_id : undefined,
      userMessageId: typeof body?.user_message_id === "string" ? body.user_message_id : undefined,
    });
  }
  if (body === null) throw new ApiError(res.status, "bad_response", "Something went wrong. Please try again.");
  return body as T;
}

export interface ChatResponse { session_id: string; user_message_id: string; message: UiMessage }

function libQuery(o: { q?: string; property?: string }): string {
  const p = new URLSearchParams();
  if (o.q && o.q.trim()) p.set("q", o.q.trim());
  if (o.property && o.property !== "all") p.set("property", o.property);
  const s = p.toString();
  return s ? `?${s}` : "";
}

export const api = {
  // `property` is sent only for a specific property; "all properties" is the default and leaves the body exactly as before.
  sendChat: (question: string, sessionId: string | null, f?: typeof fetch, property?: string) =>
    request<ChatResponse>("/api/chat", { method: "POST", body: JSON.stringify({ question, session_id: sessionId, ...(property && property !== "all" ? { property } : {}) }) }, CLIENT_TIMEOUT_MS, f),
  // SOP Library (read-only). `property` is sent only for a specific property.
  listSops: (q?: string, property?: string, f?: typeof fetch) => request<LibraryList>(`/api/sops${libQuery({ q, property })}`, {}, 30_000, f),
  getSop: (docKey: string, property?: string, f?: typeof fetch) => request<LibraryDocument>(`/api/sops/${encodeURIComponent(docKey)}${libQuery({ property })}`, {}, 30_000, f),
  listSessions: async (f?: typeof fetch) => (await request<{ sessions: UiSession[] }>("/api/sessions", {}, 30_000, f)).sessions,
  getSession: async (id: string, f?: typeof fetch) =>
    (await request<{ session: UiSession & { messages: UiMessage[] } }>(`/api/sessions/${id}`, {}, 30_000, f)).session,
  renameSession: async (id: string, title: string, f?: typeof fetch) =>
    (await request<{ session: UiSession }>(`/api/sessions/${id}`, { method: "PATCH", body: JSON.stringify({ title }) }, 30_000, f)).session,
  deleteSession: (id: string, f?: typeof fetch) => request<void>(`/api/sessions/${id}`, { method: "DELETE" }, 30_000, f),
  getSources: async (ids: string[], f?: typeof fetch, property?: string) =>
    (await request<{ sources: SourceInfo[] }>(`/api/sources?ids=${encodeURIComponent(ids.join(","))}${property && property !== "all" ? `&property=${encodeURIComponent(property)}` : ""}`, {}, 30_000, f)).sources,
};
