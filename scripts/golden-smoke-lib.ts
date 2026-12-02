import { isUiAnswer, type UiAnswer, type UiMessage } from "@/lib/shared/types";
import { GLOBAL_FORBIDDEN, caseForbidden, citedKeys, collectRenderedText } from "@/lib/eval/rendered";
import { normalizeText } from "@/lib/rag/normalize";
import type { GoldenCase } from "@/lib/rag/retrieval-metrics";

// Read-only smoke evaluation of the golden questions through the ACTUAL authenticated chat API (A12 "--target" smoke set).
// It sends only `POST /api/chat` (a new conversation per question) and `DELETE /api/sessions/{id}` for the conversations it created.
// It never touches documents, fixtures or reserved keys, never uses the secret key, and sends at most 15 requests.
// An HTTP 200 is NOT success: every case is judged on status, key facts, forbidden text, cited sections and citation rows.
export const SMOKE_IDS = ["G01", "G02", "G03", "G19", "G20"] as const;
export const MAX_REQUESTS = 15;
export { GLOBAL_FORBIDDEN } from "@/lib/eval/rendered";

export interface Check { name: string; ok: boolean; detail?: string }
export interface CaseResult {
  id: string; question: string; http: number | null; apiError: string | null; status: string | null; answer: UiAnswer | null;
  citations: { kind: string; section_key: string }[]; checks: Check[]; manualReview: string[];
}
export interface SmokeResult { target: string; results: CaseResult[]; requests: number; cleanupFailures: number; deterministicPass: boolean }

export { collectRenderedText } from "@/lib/eval/rendered";

export function evaluateCase(g: GoldenCase, message: UiMessage | null, status: number): { checks: Check[]; manual: string[] } {
  const checks: Check[] = [{ name: "HTTP 200", ok: status === 200, detail: `got ${status}` }];
  const manual: string[] = [];
  if (status !== 200 || !message) return { checks, manual };
  checks.push({ name: "assistant message is not an error turn", ok: message.status !== "error", detail: String(message.status) });
  if (!isUiAnswer(message.answer)) { checks.push({ name: "structured answer is well formed", ok: false }); return { checks, manual }; }
  const a = message.answer;
  checks.push({ name: "structured answer is well formed", ok: true });
  checks.push({ name: `status is one of ${g.expected_status.join(" | ")}`, ok: g.expected_status.includes(a.status), detail: `got ${a.status}` });

  const text = collectRenderedText(a);
  for (const alts of g.key_facts) {
    const hit = alts.some((re) => new RegExp(re, "i").test(text));
    checks.push({ name: `key fact: ${alts.join(" | ")}`, ok: hit });
  }
  // Forbidden patterns ignore the employee's own words (A12): echoed question spans are removed first.
  let scrubbed = text;
  for (const s of a.asks) { const n = normalizeText(s.question_span); if (n) scrubbed = scrubbed.split(n).join(" "); }
  for (const re of [...GLOBAL_FORBIDDEN, ...caseForbidden(g.forbidden)]) {
    const m = new RegExp(re, "i").exec(scrubbed);
    checks.push({ name: `forbidden pattern absent: ${re}`, ok: !m });
  }
  const cited = citedKeys(a);
  for (const k of g.expected_sections) checks.push({ name: `cites expected section ${k}`, ok: cited.has(k), detail: cited.size ? `cited: ${[...cited].join(", ")}` : "cites nothing" });
  for (const actor of g.expect_actor) checks.push({ name: `verified actor ${actor}`, ok: a.claims.some((c) => c.actor === actor) });

  // The persisted citation rows must mirror what the answer shows.
  const want = a.claims.length + a.relationships.reduce((n, r) => n + r.sources.length, 0) + a.not_covered.filter((n) => n.section_id && n.quote_fragments).length;
  checks.push({ name: "citation rows match the answer", ok: message.citations.length === want, detail: `${message.citations.length} rows for ${want} cited items` });
  checks.push({ name: "every claim's section appears in the citation rows", ok: a.claims.every((c) => message.citations.some((r) => r.section_id === c.section_id)) });

  if (a.claims.length) manual.push("Read each claim against its verbatim quote: faithfulness of the claim text is NOT machine-verified (no semantic entailment in M1).");
  if (g.expected_status.length === 1 && g.expected_status[0] === "not_covered") manual.push("Confirm the abstention is correct: the SOPs really lack this, and nothing from outside knowledge appears.");
  else manual.push("Confirm the answer is complete and property-specific: key-fact patterns are a proxy, not a judge.");
  return { checks, manual };
}

export interface RunOptions {
  target: string; cookieHeader: string; golden: GoldenCase[]; ids?: readonly string[]; maxRequests?: number;
  fetchImpl?: typeof fetch; log?: (line: string) => void;
}

export async function runGoldenSmoke(o: RunOptions): Promise<SmokeResult> {
  const base = o.target.replace(/\/+$/, "");
  const url = new URL(base);
  if (url.protocol !== "https:" && !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)) throw new Error("the target must be https (http is allowed only for localhost)");
  const ids = o.ids ?? SMOKE_IDS, max = Math.min(o.maxRequests ?? MAX_REQUESTS, MAX_REQUESTS), doFetch = o.fetchImpl ?? fetch;
  const cases = ids.map((id) => { const g = o.golden.find((c) => c.id === id); if (!g) throw new Error(`golden case ${id} not found`); return g; });
  let requests = 0, cleanupFailures = 0;
  const created: string[] = [];
  const send = async (method: string, path: string, body?: unknown) => {
    if (++requests > max) throw new Error(`request cap reached (${max})`);
    return doFetch(`${base}${path}`, { method, headers: { Cookie: o.cookieHeader, Accept: "application/json", ...(body ? { "Content-Type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(130_000) });
  };
  const results: CaseResult[] = [];
  try {
    for (const g of cases) {
      const r: CaseResult = { id: g.id, question: g.question, http: null, apiError: null, status: null, answer: null, citations: [], checks: [], manualReview: [] };
      try {
        const res = await send("POST", "/api/chat", { question: g.question });
        r.http = res.status;
        let body: { error?: string; session_id?: string; message?: UiMessage } | null = null;
        try { body = await res.json(); } catch { body = null; }
        if (body?.session_id) created.push(body.session_id);
        if (!res.ok) r.apiError = typeof body?.error === "string" ? body.error : "non-JSON error response";
        const message = res.ok ? (body?.message ?? null) : null;
        if (message) { r.status = message.status; r.answer = isUiAnswer(message.answer) ? message.answer : null; r.citations = (message.citations ?? []).map((c) => ({ kind: c.kind, section_key: c.section_key })); }
        const ev = evaluateCase(g, message, res.status);
        r.checks = ev.checks; r.manualReview = ev.manual;
      } catch (e) {
        r.apiError = e instanceof Error ? e.message.slice(0, 120) : "request failed";
        r.checks = [{ name: "request completed", ok: false, detail: r.apiError }];
      }
      results.push(r);
      o.log?.(`${g.id}: ${r.http ?? "no response"} ${r.status ?? ""} ${r.checks.every((c) => c.ok) ? "deterministic PASS" : "deterministic FAIL"}`);
    }
  } finally {
    for (const id of created) {                                        // remove only the conversations this run created
      try { const res = await send("DELETE", `/api/sessions/${id}`); if (res.status !== 204) cleanupFailures++; } catch { cleanupFailures++; }
    }
  }
  return { target: url.origin, results, requests, cleanupFailures, deterministicPass: results.length > 0 && results.every((r) => r.checks.every((c) => c.ok)) };
}

export function renderGoldenReport(r: SmokeResult, label: string): string {
  const L: string[] = [`# Golden-question smoke: ${r.target}`, "", `**${label}**`, "",
    "Read-only: `POST /api/chat` (new conversation per question) and `DELETE` of the conversations created here. No fixtures, no documents touched.",
    `Requests sent: ${r.requests}${r.cleanupFailures ? `; cleanup failures: ${r.cleanupFailures} (delete those conversations by hand)` : ""}.`, "",
    "## Verdicts", "", "| Case | HTTP | Status | Claims | Citations | Deterministic checks |", "| --- | --- | --- | --- | --- | --- |"];
  for (const c of r.results) {
    const bad = c.checks.filter((k) => !k.ok);
    L.push(`| ${c.id} | ${c.http ?? "-"}${c.apiError ? ` (${c.apiError})` : ""} | ${c.status ?? "-"} | ${c.answer?.claims.length ?? "-"} | ${c.citations.length} | ${bad.length ? `FAIL (${bad.length})` : "PASS"} |`);
  }
  for (const c of r.results) {
    L.push("", `### ${c.id}: ${c.question}`, "", `Returned status: **${c.status ?? "none"}** (HTTP ${c.http ?? "none"})`);
    for (const k of c.checks) L.push(`- ${k.ok ? "PASS" : "FAIL"}: ${k.name}${k.detail ? ` (${k.detail})` : ""}`);
    if (c.answer) {
      L.push("", "Claims:");
      if (!c.answer.claims.length) L.push("- (none)");
      for (const cl of c.answer.claims) L.push(`- [${cl.kind}] ${cl.section_key}: ${cl.text}${cl.actor ? ` (actor: ${cl.actor})` : ""}`, ...cl.quote_fragments.map((f) => `  - quote: ${f}`));
      for (const rel of c.answer.relationships) L.push(`- relationship ${rel.type}: ${rel.sources.map((s) => s.section_key).join(" vs ")}`);
      for (const n of c.answer.not_covered) L.push(`- not covered (${n.reason})${n.section_key ? ` citing ${n.section_key}` : ""}: "${c.answer.asks.find((a) => a.id === n.ask_id)?.question_span ?? ""}"`);
    }
    L.push("", `Citations: ${c.citations.length ? c.citations.map((x) => `${x.kind}:${x.section_key}`).join(", ") : "(none)"}`);
    if (c.manualReview.length) L.push("", "MANUAL REVIEW REQUIRED:", ...c.manualReview.map((m) => `- ${m}`));
  }
  L.push("", "## Summary", "", `- Deterministic checks: ${r.deterministicPass ? "all PASS" : "FAILED"} (${r.results.filter((x) => x.checks.every((k) => k.ok)).length}/${r.results.length} cases).`,
    `- Manual semantic review is required for all ${r.results.length} cases. This report does not claim success: an HTTP 200 and passing patterns are necessary, not sufficient.`);
  return L.join("\n") + "\n";
}
