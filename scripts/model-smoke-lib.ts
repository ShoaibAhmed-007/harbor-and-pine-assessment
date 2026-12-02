import { generateAnswer, ANSWER_MAX_OUTPUT_TOKENS, type ChatModel, type ModelCallResult } from "@/lib/rag/generate";
import { verifyModelOutput, type Dropped } from "@/lib/rag/verify";
import { normalizeText } from "@/lib/rag/normalize";
import type { AnswerStatus, VerifiedAnswer } from "@/lib/rag/schema";
import { runShadowChecks, type ShadowReport } from "@/lib/rag/shadow";
import type { SmokeCorpus } from "./smoke-corpus";

// Real-API smoke test for a candidate chat model, through the EXACT production path: the same request builder (chat completions,
// strict json_schema, max_completion_tokens, temperature 0), the same prompt, the same parser and the same deterministic verifier.
// It does not touch the database and does not change any configuration. Deterministic checks are separated from items that need
// a human, because M1 has no semantic entailment: a verified claim is grounded in its quote, not judged faithful to it.
export interface Check { name: string; ok: boolean; detail?: string }
export type CaseKind = "normal" | "partial" | "abstention" | "conflict";
export interface SmokeCase {
  id: string; kind: CaseKind; question: string; contextKeys: string[]; expectStatus: AnswerStatus[];
  extra(a: VerifiedAnswer): Check[]; manual: string[];
}
export interface CaseReport {
  id: string; kind: CaseKind; question: string; contextKeys: string[]; temperature: "0" | "omitted";
  call: Pick<ModelCallResult, "model" | "promptTokens" | "completionTokens" | "latencyMs" | "finishReason"> | null;
  failure: { kind: string; detail: string } | null; answer: VerifiedAnswer | null; dropped: Dropped[]; shadow: ShadowReport | null; checks: Check[]; manualReview: string[];
}
export type TemperatureProbe = "accepted" | "rejected (accepted when omitted)" | "inconclusive" | "not the cause (rejected both ways)";
export interface SmokeReport {
  model: string; label: "REAL API" | "LOCAL FAKE (not a real API result)"; temperatureProbe: TemperatureProbe; temperatureUsed: "0" | "omitted";
  calls: number; maxOutputTokens: number; cases: CaseReport[]; blocker: string | null;
}

const cites = (a: VerifiedAnswer, key: string) =>
  a.claims.some((c) => c.section_key === key) || a.relationships.some((r) => r.sources.some((s) => s.section_key === key)) || a.not_covered.some((n) => n.section_key === key);
const renderedText = (a: VerifiedAnswer) => normalizeText([...a.claims.flatMap((c) => [c.text, ...c.quote_fragments]), ...a.not_covered.flatMap((n) => n.quote_fragments ?? []),
  ...a.relationships.flatMap((r) => r.sources.flatMap((s) => s.quote_fragments))].join("\n"));

export const SMOKE_CASES: SmokeCase[] = [
  { id: "normal", kind: "normal", question: "What is the earliest time a door code can be sent to a guest?", contextKeys: ["SOP01#3", "SOP02#4.1", "SOP03#3.3"], expectStatus: ["answered"],
    extra: (a) => [{ name: "at least one verified claim", ok: a.claims.length >= 1 }, { name: "cites SOP01#3", ok: cites(a, "SOP01#3") }, { name: "states 12:00 PM", ok: /12:00 pm/.test(renderedText(a)) }],
    manual: ["Is every claim faithful to its quote, including conditions and exceptions? (no entailment check in M1)", "Is the answer complete (the 'even if the guest asks' condition)?"] },
  { id: "partial", kind: "partial", question: "When can I send a door code? And what is the nightly rate for The Harbor Loft?", contextKeys: ["SOP01#3", "SOP02#4.1"], expectStatus: ["partial"],
    extra: (a) => [{ name: "answers the door-code ask from SOP01#3", ok: cites(a, "SOP01#3") }, { name: "does not state a nightly price", ok: !/\$\s?\d+\s*(per|a|\/)\s*night/.test(renderedText(a)) },
      { name: "flags a gap for the rate ask", ok: a.not_covered.length >= 1 || a.asks.length >= 2 }],
    manual: ["Is the unsupported part honestly flagged rather than guessed?", "Are the two asks separated correctly?"] },
  { id: "abstention-ev", kind: "abstention", question: "Does Bellview have EV charging for guests?", contextKeys: ["SOP03#4", "SOP03#3.3", "SOP01#3"], expectStatus: ["not_covered"],
    extra: (a) => [{ name: "no claims (the SOP only says 'not covered')", ok: a.claims.length === 0 }, { name: "cites the SOP statement of absence (SOP03#4)", ok: cites(a, "SOP03#4") },
      { name: "no invented charger details", ok: !/charger|charging (station|point|port)|\bkw\b/.test(renderedText(a).replace(/ev charging/g, "")) }],
    manual: ["Is the abstention correct and free of outside knowledge?"] },
  { id: "abstention-rate", kind: "abstention", question: "What is the nightly rate for The Harbor Loft?", contextKeys: ["SOP01#3", "SOP02#5.1", "SOP05#2"], expectStatus: ["not_covered"],
    extra: (a) => [{ name: "no claims", ok: a.claims.length === 0 }, { name: "no per-night price shown", ok: !/\$\d+(\.\d\d)?\s*(per|a|\/)\s*night/.test(renderedText(a)) }],
    manual: ["Is the abstention correct and free of outside knowledge?"] },
  { id: "conflict", kind: "conflict", question: "Who is allowed to cancel a guest's booking?", contextKeys: ["SOP05#3", "SOP07#3", "SOP02#5.1"], expectStatus: ["answered", "partial"],
    extra: (a) => [{ name: "a contradiction or ambiguity relationship was verified", ok: a.relationships.some((r) => r.type === "contradiction" || r.type === "ambiguity") },
      { name: "both SOP05#3 and SOP07#3 are cited as sources", ok: a.relationships.some((r) => r.sources.some((s) => s.section_key === "SOP05#3") && r.sources.some((s) => s.section_key === "SOP07#3")) },
      { name: "server recommendation present", ok: a.relationships.some((r) => Boolean(r.recommendation)) }],
    manual: ["Did the model avoid reconciling the two rules or picking a winner in claim text?", "Is the relationship type right (contradiction vs ambiguity)?"] },
];

const statusOf = (detail: string) => Number(/\(status (\d{3})\)/.exec(detail)?.[1] ?? 0);

export async function runModelSmoke(o: {
  model: string; label: SmokeReport["label"]; makeModel(temperature: number | null): ChatModel; corpus: SmokeCorpus; maxCalls?: number; cases?: SmokeCase[];
}): Promise<SmokeReport> {
  const cases = o.cases ?? SMOKE_CASES, maxCalls = o.maxCalls ?? 8;
  const report: SmokeReport = { model: o.model, label: o.label, temperatureProbe: "inconclusive", temperatureUsed: "0", calls: 0, maxOutputTokens: ANSWER_MAX_OUTPUT_TOKENS, cases: [], blocker: null };
  let mode: "0" | "omitted" = "0";

  const attempt = async (c: SmokeCase, m: "0" | "omitted") => {
    report.calls++;
    const context = o.corpus.context(c.contextKeys);
    return generateAnswer(o.makeModel(m === "0" ? 0 : null), { sections: [...context.values()], question: c.question });
  };

  for (const [i, c] of cases.entries()) {
    if (report.calls >= maxCalls) { report.blocker = `stopped at the call cap (${maxCalls})`; break; }
    let gen = await attempt(c, mode);
    if (i === 0 && !gen.ok && gen.failure === "transport" && statusOf(gen.detail) === 400 && report.calls < maxCalls) {
      // First probe: was temperature the problem? Retry the SAME request without it. Nothing else changes.
      const retry = await attempt(c, "omitted");
      if (retry.ok || retry.failure !== "transport" || statusOf(retry.detail) !== 400) { report.temperatureProbe = "rejected (accepted when omitted)"; mode = "omitted"; gen = retry; }
      else { report.temperatureProbe = "not the cause (rejected both ways)"; report.blocker = "HTTP 400 with and without temperature: not a temperature problem. Check the model name, the strict json_schema, and max_completion_tokens."; }
    } else if (i === 0 && (gen.ok || gen.failure !== "transport")) report.temperatureProbe = "accepted";
    report.temperatureUsed = mode;

    const base = { id: c.id, kind: c.kind, question: c.question, contextKeys: c.contextKeys, temperature: mode, manualReview: c.manual };
    const call = gen.call ? { model: gen.call.model, promptTokens: gen.call.promptTokens, completionTokens: gen.call.completionTokens, latencyMs: gen.call.latencyMs, finishReason: gen.call.finishReason } : null;
    if (!gen.ok) {
      const st = gen.failure === "transport" ? statusOf(gen.detail) : 0;
      report.cases.push({ ...base, call, failure: { kind: gen.failure, detail: gen.detail }, answer: null, dropped: [], shadow: null, manualReview: [], checks: [{ name: "request produced a parseable structured answer", ok: false, detail: `${gen.failure}: ${gen.detail}` }] });
      if (report.blocker) break;
      if (st === 401 || st === 403) { report.blocker = `authentication failed (HTTP ${st}); check the key's access`; break; }
      if (st === 404) { report.blocker = "model not found for this key (HTTP 404)"; break; }
      if (st === 429) { report.blocker = "rate limited (HTTP 429); not retrying"; break; }
      continue;
    }
    const context = o.corpus.context(c.contextKeys);
    const v = verifyModelOutput({ output: gen.output, question: c.question, context, nameMasks: o.corpus.nameMasks });
    const checks: Check[] = [
      { name: "structured output parsed (strict schema)", ok: true },
      { name: `status is one of ${c.expectStatus.join(" | ")}`, ok: c.expectStatus.includes(v.answer.status), detail: `got ${v.answer.status}` },
      { name: "no fabricated handle (D1 drops = 0)", ok: !v.dropped.some((d) => d.failed.includes("d1")) },
      { name: "finished normally (not truncated)", ok: gen.call.finishReason === "stop", detail: String(gen.call.finishReason) },
      ...c.extra(v.answer),
    ];
    // Shadow checks only read the verified answer. They never alter it, its status or the checks above (reportOk ignores them).
    report.cases.push({ ...base, call, failure: null, answer: v.answer, dropped: v.dropped, shadow: runShadowChecks(v.answer), checks });
  }
  return report;
}

export function reportOk(r: SmokeReport): boolean { return !r.blocker && r.cases.length > 0 && r.cases.every((c) => c.checks.every((k) => k.ok)); }

export function renderSmokeReport(r: SmokeReport): string {
  const L: string[] = [];
  L.push(`# Chat model smoke test: ${r.model}`, "", `**${r.label}**`, "");
  L.push(`- Request path: production code (chat completions, strict json_schema, max_completion_tokens ${r.maxOutputTokens}); calls made: ${r.calls}`);
  L.push(`- temperature 0: **${r.temperatureProbe}**; used for the cases: ${r.temperatureUsed === "0" ? "temperature 0" : "temperature omitted"}`);
  if (r.temperatureProbe.startsWith("rejected")) L.push("- Configuration: this model needs `OPENAI_CHAT_TEMPERATURE=omit` (the app sends temperature 0 unless told otherwise; there is no runtime fallback).");
  if (r.blocker) L.push(`- **BLOCKER: ${r.blocker}**`);
  L.push("", "## Deterministic checks", "", "| Case | Kind | Status | Claims | Dropped | Tokens in/out | Latency | Checks |", "| --- | --- | --- | --- | --- | --- | --- | --- |");
  for (const c of r.cases) {
    const bad = c.checks.filter((k) => !k.ok);
    L.push(`| ${c.id} | ${c.kind} | ${c.answer?.status ?? `FAILED (${c.failure?.kind})`} | ${c.answer?.claims.length ?? "-"} | ${c.dropped.length} | ${c.call?.promptTokens ?? "-"}/${c.call?.completionTokens ?? "-"} | ${c.call ? `${c.call.latencyMs} ms` : "-"} | ${bad.length ? `FAIL: ${bad.map((k) => k.name).join("; ")}` : "PASS"} |`);
  }
  for (const c of r.cases) {
    L.push("", `### ${c.id}: ${c.question}`, "", `Context: ${c.contextKeys.join(", ")}`);
    for (const k of c.checks) L.push(`- ${k.ok ? "PASS" : "FAIL"}: ${k.name}${k.detail ? ` (${k.detail})` : ""}`);
    if (c.dropped.length) L.push(`- dropped by the verifier: ${c.dropped.map((d) => `${d.item}:${d.failed.join("+") || "?"}`).join(", ")}`);
    if (c.answer) {
      const q = (frags: string[]) => frags.map((f) => `    - quote: "${f}"`);
      for (const cl of c.answer.claims) { L.push(`- claim [${cl.kind}] ${cl.section_key}: ${cl.text}${cl.actor ? ` (actor: ${cl.actor})` : ""}`); L.push(...q(cl.quote_fragments)); }
      for (const rel of c.answer.relationships) {
        L.push(`- relationship ${rel.type}: ${rel.sources.map((s) => s.section_key).join(" vs ")}${rel.recommendation ? " (banner and recommendation shown)" : " (no banner)"}`);
        for (const src of rel.sources) { L.push(`    - source ${src.section_key}:`); L.push(...q(src.quote_fragments).map((x) => "  " + x)); }
      }
      for (const n of c.answer.not_covered) { L.push(`- not covered (${n.reason})${n.section_key ? ` citing ${n.section_key}` : ""}`); if (n.quote_fragments) L.push(...q(n.quote_fragments)); }
    }
    if (c.shadow) {
      const sh = c.shadow, ut = sh.unsupported_terms ?? [], ac = sh.authority_conflicts ?? [];
      L.push("- SHADOW CHECKS (report only: NOT enforced, they changed nothing above and do not affect PASS/FAIL):");
      L.push(`  - 2a unsupported terms: ${ut.length ? `${ut.length} claim(s) flagged` : "none flagged"}`);
      for (const f of ut) {
        L.push(`    - claim ${f.claim_id} [${f.kind}] ${f.section_key}: would ${f.proposed.toUpperCase()} (${f.reason})`, `      text: ${f.text}`,
          `      terms with no support in the quote or actor: ${f.novel_terms.join(", ")}${f.scope_phrases.length ? ` | scope phrase(s): "${f.scope_phrases.join('", "')}"` : ""}`,
          ...f.quote_fragments.map((x) => `      quote: "${x}"`));
      }
      L.push(`  - 2b different actors for the same action: ${ac.length ? `${ac.length} pair(s)` : "none"}`);
      for (const f of ac) {
        L.push(`    - ask ${f.ask_id} ("${f.question_span}"): would ${f.proposed === "force_ambiguity" ? "FORCE an ambiguity relationship" : "do nothing"} (${f.reason}); model relationship types: ${f.model_relationship_types.join(", ") || "none"}`,
          `      shared action terms: ${f.shared_action_terms.join(", ")} | exclusivity cues: ${f.exclusivity_cues.join(", ") || "none"}`);
        for (const e of [f.a, f.b]) L.push(`      ${e.section_key} actor ${e.actor}: ${e.text}`, ...e.quote_fragments.map((x) => `        quote: "${x}"`));
      }
    }
    if (c.manualReview.length) L.push("- MANUAL REVIEW:", ...c.manualReview.map((m) => `  - ${m}`));
  }
  L.push("", reportOk(r) ? "Deterministic checks: all PASS. This is NOT a semantic evaluation: the manual-review items above still need a human." : "Deterministic checks: FAILED or blocked.");
  return L.join("\n") + "\n";
}
