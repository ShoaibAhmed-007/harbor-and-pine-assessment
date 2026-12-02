import { vi } from "vitest";
import { verifyModelOutput } from "@/lib/rag/verify";
import { extractTemplateCard } from "@/lib/rag/templates";
import type { ModelOutput } from "@/lib/rag/schema";
import type { SourceInfo, UiAnswer, UiMessage } from "@/lib/shared/types";
import { buildCitations } from "@/lib/rag/citations";
import { ask, claim, ctx, emptyOutput, nameMasks, section } from "../unit/rag-fixtures";

// Real data for UI tests: answers come out of the real verifier on real SOP text; sources are built from the real chunker output.
export function sourceFor(key: string, over: Partial<SourceInfo> = {}): SourceInfo {
  const { doc, s } = section(key);
  const templates = s.template_ids.flatMap((t) => { const c = extractTemplateCard(s.content_md, t); return c ? [{ id: c.id, title: c.title, text: c.text }] : []; });
  return { id: `id-${key}`, section_key: key, part: s.part, heading_path: s.heading_path, content_md: s.content_md, is_active: true,
    doc: { doc_key: doc.doc_key, title: doc.title, owner: doc.owner, last_reviewed: doc.last_reviewed, version: 1, status: "active" }, templates,
    currency: { state: "current", current_section_id: `id-${key}` }, ...over };
}

export function verified(output: ModelOutput, question: string, keys: string[]) {
  const context = ctx(...keys);
  const v = verifyModelOutput({ output, question, context, nameMasks });
  return { answer: v.answer as UiAnswer, citations: buildCitations(v.answer) };
}
export function assistantMessage(output: ModelOutput, question: string, keys: string[], id = "m1"): UiMessage {
  const { answer, citations } = verified(output, question, keys);
  return { id, role: "assistant", status: answer.status, content: "RAW-CONTENT-SENTINEL (must never be rendered)", answer, citations };
}

export const DOOR_Q = "What is the earliest time a door code can be sent to a guest?";
export const doorOutput = (): ModelOutput => ({ ...emptyOutput(), asks: [ask("a1", "earliest time a door code can be sent")], claims: [claim({ id: "c1", handle: "S1",
  text: "Door codes are never sent earlier than 12:00 PM on the arrival day.", quote_fragments: ["Never send door codes earlier than 12:00 PM on the arrival day"] })] });
export const doorMessage = (id = "m1") => assistantMessage(doorOutput(), DOOR_Q, ["SOP01#3"], id);

// ---- routed fetch mock ----
export type Handler = (req: { url: URL; method: string; body: unknown }) => Response | Promise<Response> | { status?: number; json?: unknown; headers?: Record<string, string> };
export function installFetch(handlers: Record<string, Handler>) {
  const calls: { method: string; path: string; body: unknown }[] = [];
  const fn = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), "http://localhost");
    const method = (init?.method ?? "GET").toUpperCase();
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ method, path: url.pathname + url.search, body });
    const key = Object.keys(handlers).find((k) => { const [m, p] = k.split(" "); return m === method && (p.endsWith("*") ? url.pathname.startsWith(p.slice(0, -1)) : p === url.pathname); });
    if (!key) return Response.json({ error: "not_found", message: `unmocked ${method} ${url.pathname}` }, { status: 404 });
    const r = await handlers[key]({ url, method, body });
    if (r instanceof Response) return r;
    return r.status === 204 ? new Response(null, { status: 204 }) : Response.json(r.json ?? {}, { status: r.status ?? 200, headers: r.headers });
  });
  globalThis.fetch = fn as unknown as typeof fetch;
  return { fn, calls };
}
export const sourcesHandler = (infos: SourceInfo[]): Handler => ({ url }) => {
  const ids = (url.searchParams.get("ids") ?? "").split(",");
  return { json: { sources: infos.filter((i) => ids.includes(i.id)) } };
};
export const SESSION = { id: "33333333-3333-4333-8333-333333333333", title: "Door codes", created_at: new Date().toISOString(), updated_at: new Date().toISOString() };
