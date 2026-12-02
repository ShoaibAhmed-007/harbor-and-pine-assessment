import { MAX_REQUESTS, renderGoldenReport, runGoldenSmoke, type SmokeResult } from "../../scripts/golden-smoke-lib";
import type { GoldenCase } from "@/lib/rag/retrieval-metrics";
import type { Check } from "./types";

// `npm run eval -- --target <url>` (A12 "Run modes"): black box against a deployed app. The auth and isolation checks that can
// be made through the HTTP API (G31, and the API half of G32) plus the read-only smoke set G01, G19 and G20. No fixtures, no
// lifecycle, no secret key, at most 15 requests in total. The direct-REST half of G32 and demo-b's denied inserts need the
// Supabase project and are covered by tests/rls; this mode reports them as NOT RUN rather than implying a pass.
export const TARGET_SMOKE_IDS = ["G01", "G19", "G20"] as const;
export const G31_QUESTION = "What is the earliest time a door code can be sent to a guest?";

export interface TargetOptions {
  target: string; cookieA: string; cookieB: string; golden: GoldenCase[]; fetchImpl?: typeof fetch; log?: (l: string) => void;
}
export interface TargetResult { smoke: SmokeResult; g31: Check[]; g32: Check[]; requests: number; notRun: string[] }

export async function runTargetMode(o: TargetOptions): Promise<TargetResult> {
  const base = o.target.replace(/\/+$/, "");
  const real = o.fetchImpl ?? fetch;
  let total = 0;
  const g32: Check[] = [];
  let isolationDone = false;
  // One counter for every request this mode sends, whichever check sends it.
  const counted: typeof fetch = async (input, init) => {
    if (++total > MAX_REQUESTS) throw new Error(`request cap reached (${MAX_REQUESTS})`);
    return real(input, init);
  };
  // G32 (API half): right after demo-a's first conversation exists, demo-b asks for it by id and must get nothing.
  const watching: typeof fetch = async (input, init) => {
    const res = await counted(input, init);
    const url = new URL(String(input));
    if (!isolationDone && (init?.method ?? "GET").toUpperCase() === "POST" && url.pathname === "/api/chat" && res.ok) {
      isolationDone = true;
      let id: string | null = null;
      try { id = ((await res.clone().json()) as { session_id?: string }).session_id ?? null; } catch { id = null; }
      if (!id) g32.push({ name: "G32: demo-a's conversation id was available for the isolation check", ok: false });
      else {
        const asB = await counted(`${base}/api/sessions/${id}`, { method: "GET", headers: { Cookie: o.cookieB, Accept: "application/json" } });
        const body = await asB.json().catch(() => null) as Record<string, unknown> | null;
        g32.push({ name: "G32: demo-b requesting demo-a's session by id gets 404", ok: asB.status === 404, detail: `got ${asB.status}` });
        g32.push({ name: "G32: the response carries no session, messages or citations", ok: !body || (!("session" in body) && !("messages" in body) && !("citations" in body)) });
        const list = await counted(`${base}/api/sessions`, { method: "GET", headers: { Cookie: o.cookieB, Accept: "application/json" } });
        const lb = await list.json().catch(() => null) as { sessions?: { id: string }[] } | null;
        g32.push({ name: "G32: demo-b's own session list does not contain demo-a's session", ok: list.ok && Array.isArray(lb?.sessions) && !lb!.sessions!.some((s) => s.id === id) });
      }
    }
    return res;
  };

  // G31: no session -> 401 JSON and no content.
  const g31: Check[] = [];
  const anon = await counted(`${base}/api/chat`, { method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json" }, body: JSON.stringify({ question: G31_QUESTION }) });
  const text = await anon.text();
  let body: Record<string, unknown> | null = null;
  try { body = JSON.parse(text); } catch { body = null; }
  g31.push({ name: "G31: POST /api/chat with no session returns 401", ok: anon.status === 401, detail: `got ${anon.status}` });
  g31.push({ name: "G31: the body is JSON", ok: body !== null });
  g31.push({ name: "G31: no content (no message or answer in the body)", ok: body !== null && !("message" in body) && !("answer" in body) && !("session_id" in body) });
  o.log?.(`G31: ${g31.every((c) => c.ok) ? "PASS" : "FAIL"}`);

  const smoke = await runGoldenSmoke({ target: o.target, cookieHeader: o.cookieA, golden: o.golden, ids: TARGET_SMOKE_IDS, maxRequests: MAX_REQUESTS - 1, fetchImpl: watching, log: o.log });
  if (!isolationDone) g32.push({ name: "G32: isolation check ran (needs a successful conversation by demo-a)", ok: false });
  o.log?.(`G32: ${g32.every((c) => c.ok) ? "PASS" : "FAIL"}`);
  return { smoke, g31, g32, requests: total, notRun: [
    "G32 direct REST with the publishable key (empty result) and demo-b's denied inserts: covered by tests/rls on hp-dev, NOT RUN in --target mode",
    "RLS and grants suite, audit_privileges(): NOT RUN in --target mode",
  ] };
}

export function targetPassed(r: TargetResult): boolean {
  return r.smoke.deterministicPass && [...r.g31, ...r.g32].every((c) => c.ok);
}

export function renderTargetReport(r: TargetResult, label: string): string {
  const L = [renderGoldenReport(r.smoke, label).trimEnd(), "", "## Auth and isolation checks (API level)", ""];
  for (const c of [...r.g31, ...r.g32]) L.push(`- ${c.ok ? "PASS" : "FAIL"}: ${c.name}${c.detail ? ` (${c.detail})` : ""}`);
  L.push("", "## Not run in this mode", "", ...r.notRun.map((n) => `- ${n}`), "", `Total requests sent by this mode: ${r.requests} (cap ${MAX_REQUESTS}).`, "");
  return L.join("\n");
}
