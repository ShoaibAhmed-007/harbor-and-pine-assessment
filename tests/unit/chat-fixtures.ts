import { vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Embedder } from "@/lib/ingest/embed";
import type { ChatModel, ModelCallResult } from "@/lib/rag/generate";
import type { ChatDeps } from "@/lib/chat/handler";
import type { VerifierModel } from "@/lib/rag/verifier";
import { allSections } from "./rag-fixtures";
import { scriptedVerifier } from "./verifier-fixtures";

// Fakes for the chat pipeline and API unit tests. The corpus is the REAL SOPs, so verification runs on real text.
type Result = { data: unknown; error: unknown };

// Every builder method returns the chain; awaiting it yields the result for that table.
export function chain(result: () => Result) {
  const c: unknown = new Proxy(function () {}, {
    get(_t, prop) {
      if (prop === "then") return (res: (v: Result) => unknown, rej: (e: unknown) => unknown) => Promise.resolve(result()).then(res, rej);
      return () => c;
    },
  });
  return c;
}

export const sectionId = (key: string) => `id-${key}`;
export const corpusRows = () => allSections.map(({ doc, s }) => ({
  id: sectionId(s.section_key), section_key: s.section_key, part: s.part, numbering: s.numbering, heading: s.heading,
  heading_path: s.heading_path, content_md: s.content_md, template_ids: s.template_ids, xrefs: s.xrefs, embed_text: s.embed_text,
  token_count: s.token_count, ordinal: s.ordinal, parent_key: s.parent_key, is_active: true,
  sop_documents: { doc_key: doc.doc_key, title: doc.title, owner: doc.owner, last_reviewed: doc.last_reviewed, version: 1, status: "active" },
}));

export interface UserClientOpts {
  hybridKeys?: string[]; cosine?: number | null; lexCov?: number;
  hybridError?: boolean; sectionsError?: boolean;
  historyReadError?: boolean;   // the SECOND messages read (the rewrite history, after the pending-turn check) fails
  messagesData?: unknown[];   // rows returned for the messages table (history for the rewrite; newest first)
  sessionOwned?: boolean; lastMessage?: { role: string; created_at: string } | null; sessionLookupError?: boolean;
}
export function makeUserClient(o: UserClientOpts = {}) {
  const { hybridKeys = ["SOP01#3"], cosine = 0.5, lexCov = 0.8 } = o;
  let messageReads = 0;
  const rpc = vi.fn(async (name: string) => {
    if (name !== "hybrid_search") return { data: null, error: { message: "unexpected rpc" } };
    if (o.hybridError) return { data: null, error: { message: "SECRET-PROVIDER-DETAIL permission denied" } };
    return { data: hybridKeys.map((k, i) => ({ section_id: sectionId(k), section_key: k, doc_key: k.split("#")[0], document_id: "d",
      rrf: 1 / (60 + i + 1), vec_rank: i + 1, fts_rank: i + 1, cosine, lex_cov: lexCov })), error: null };
  });
  const from = vi.fn((table: string) => {
    if (table === "sop_sections") return chain(() => o.sectionsError ? { data: null, error: { message: "boom" } } : { data: corpusRows(), error: null });
    if (table === "sop_documents") return chain(() => ({ data: [...new Set(allSections.map((x) => x.doc.doc_key))].map((k) => ({ doc_key: k, version: 1 })), error: null }));
    if (table === "chat_sessions") return chain(() => o.sessionLookupError ? { data: null, error: { message: "boom" } } : { data: o.sessionOwned === false ? null : { id: "x" }, error: null });
    if (table === "messages") return chain(() => (o.historyReadError && ++messageReads > 1 ? { data: null, error: { message: "boom" } } : { data: o.messagesData ?? (o.lastMessage ? [o.lastMessage] : []), error: null }));
    return chain(() => ({ data: [], error: null }));
  });
  return { rpc, from, client: { rpc, from } as unknown as SupabaseClient };
}

export const fakeEmbedder = (impl?: () => Promise<number[][]>): Embedder & { embed: ReturnType<typeof vi.fn> } => ({
  model: "fake-embed", embed: vi.fn(impl ?? (async (t: string[]) => t.map(() => [0.1, 0.2, 0.3]))),
});

export const DOOR_Q = "What is the earliest time a door code can be sent to a guest?";
const call = (text: string, over: Partial<ModelCallResult> = {}): ModelCallResult => ({ text, promptTokens: 120, completionTokens: 40,
  latencyMs: 25, finishReason: "stop", refusal: null, model: "scripted-chat", ...over });

// A model that reads the real prompt, finds the handle assigned to a section key, and cites it verbatim.
export function doorCodeModel(over: Partial<ModelCallResult> = {}): ChatModel & { generate: ReturnType<typeof vi.fn> } {
  return { model: "scripted-chat", generate: vi.fn(async (req: { user: string }) => {
    const h = /handle='(S\d+)' key='SOP01#3'/.exec(req.user)?.[1];
    const reply = { asks: [{ id: "a1", question_span: "earliest time a door code can be sent" }], asker_role_claim: false,
      claims: h ? [{ id: "c1", ask_id: "a1", kind: "fact", text: "Door codes are never sent earlier than 12:00 PM on the arrival day.", handle: h,
        quote_fragments: ["Never send door codes earlier than 12:00 PM on the arrival day"], actor: null, template_id: null }] : [],
      relationships: [], not_covered: [] };
    return call(JSON.stringify(reply), over);
  }) };
}
export const rawModel = (text: string, over: Partial<ModelCallResult> = {}): ChatModel & { generate: ReturnType<typeof vi.fn> } =>
  ({ model: "scripted-chat", generate: vi.fn(async () => call(text, over)) });
export const throwingModel = (msg = "SECRET-PROVIDER-DETAIL upstream exploded"): ChatModel & { generate: ReturnType<typeof vi.fn> } =>
  ({ model: "scripted-chat", generate: vi.fn(async () => { throw new Error(msg); }) });
export const hangingModel = (): ChatModel & { generate: ReturnType<typeof vi.fn> } =>
  ({ model: "scripted-chat", generate: vi.fn(() => new Promise<ModelCallResult>(() => {})) });

export interface AdminOpts {
  rateLimits?: { allowed: boolean; retry_after: number }[];   // per call, in order; default all allowed
  rateLimitError?: boolean;
  startTurnError?: { code?: string; message: string };
  finishTurnError?: { code?: string; message: string };
  sessionId?: string;
}
export function makeAdmin(o: AdminOpts = {}) {
  let rl = 0;
  const rpc = vi.fn(async (name: string, args: Record<string, unknown>) => {
    if (name === "rate_limit_hit") {
      if (o.rateLimitError) return { data: null, error: { message: "db down" } };
      return { data: [o.rateLimits?.[rl++] ?? { allowed: true, retry_after: 1 }], error: null };
    }
    if (name === "start_turn") {
      if (o.startTurnError) return { data: null, error: o.startTurnError };
      return { data: [{ session_id: (args.p_session_id as string | null) ?? o.sessionId ?? "sess-1", message_id: "umsg-1" }], error: null };
    }
    if (name === "finish_turn") {
      if (o.finishTurnError) return { data: null, error: o.finishTurnError };
      return { data: "amsg-1", error: null };
    }
    return { data: null, error: { message: "unexpected rpc" } };
  });
  const from = vi.fn(() => { throw new Error("the secret-key client must not be used for table reads in the chat path"); });
  return { rpc, from, client: { rpc, from } as unknown as SupabaseClient };
}

export const USER = { id: "11111111-1111-4111-8111-111111111111" };
export const OTHER_SESSION = "33333333-3333-4333-8333-333333333333";

export interface DepsOverrides {
  authenticate?: ChatDeps["authenticate"]; user?: ReturnType<typeof makeUserClient>; admin?: ReturnType<typeof makeAdmin>;
  model?: ChatModel; verifier?: VerifierModel; embedder?: Embedder; rateLimit?: ChatDeps["rateLimit"]; limits?: ChatDeps["limits"]; now?: ChatDeps["now"];
  logs?: { event: string; data: Record<string, unknown> }[];
}
export function makeDeps(over: DepsOverrides = {}) {
  const user = over.user ?? makeUserClient();
  const admin = over.admin ?? makeAdmin();
  const logs = over.logs ?? [];
  const deps: ChatDeps = {
    authenticate: over.authenticate ?? (async () => ({ user: USER, supabase: user.client })),
    admin: () => admin.client,
    embedder: () => over.embedder ?? fakeEmbedder(),
    model: () => over.model ?? doorCodeModel(),
    verifier: () => over.verifier ?? scriptedVerifier(),
    rateLimit: over.rateLimit ?? { perMinute: 10, perHour: 150, globalPerHour: 600 },
    limits: over.limits, now: over.now,
    log: (event, data) => logs.push({ event, data }),
  };
  return { deps, user, admin, logs };
}

export const post = (body: unknown, headers: Record<string, string> = {}) => new Request("http://localhost/api/chat", {
  method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: typeof body === "string" ? body : JSON.stringify(body) });
