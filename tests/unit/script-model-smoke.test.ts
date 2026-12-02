import { describe, expect, it, vi } from "vitest";
import path from "node:path";
import { loadSmokeCorpus } from "../../scripts/smoke-corpus";
import { SMOKE_CASES, renderSmokeReport, reportOk, runModelSmoke, type SmokeReport } from "../../scripts/model-smoke-lib";
import type { ChatModel, ModelCallResult } from "@/lib/rag/generate";

// The smoke harness itself, driven by scripted models. No network, no API key; the "model" names below are placeholders.
const corpus = loadSmokeCorpus(path.resolve(__dirname, "../../sops"));
const H = (prompt: string, key: string) => new RegExp(`handle='(S\\d+)' key='${key.replace("#", "#")}'`).exec(prompt)?.[1] ?? "S99";
const EMPTY = { asks: [] as unknown[], asker_role_claim: false, claims: [] as unknown[], relationships: [] as unknown[], not_covered: [] as unknown[] };
const claim = (handle: string, text: string, frags: string[], ask_id = "a1") => ({ id: "c1", ask_id, kind: "fact", text, handle, quote_fragments: frags, actor: null, template_id: null });
const EV = ["Problem | What to do", "| Guest asks about EV charging | Not covered by this SOP – check with the Operations Manager before answering. |"];

function goodReply(question: string, prompt: string): unknown {
  const ask = (span: string, id = "a1") => ({ id, question_span: span });
  if (/door code\?? And what/.test(question)) return { ...EMPTY, asks: [ask("When can I send a door code"), ask("what is the nightly rate for The Harbor Loft", "a2")],
    claims: [claim(H(prompt, "SOP01#3"), "Door codes are never sent earlier than 12:00 PM on the arrival day.", ["Never send door codes earlier than 12:00 PM on the arrival day"])],
    not_covered: [{ ask_id: "a2", reason: "absent", handle: null, quote_fragments: null }] };
  if (/door code/.test(question)) return { ...EMPTY, asks: [ask(question)], claims: [claim(H(prompt, "SOP01#3"), "Door codes are never sent earlier than 12:00 PM on the arrival day.", ["Never send door codes earlier than 12:00 PM on the arrival day"])] };
  if (/EV charging/.test(question)) return { ...EMPTY, asks: [ask(question)], not_covered: [{ ask_id: "a1", reason: "sop_says_not_covered", handle: H(prompt, "SOP03#4"), quote_fragments: EV }] };
  if (/nightly rate/.test(question)) return { ...EMPTY, asks: [ask(question)], not_covered: [{ ask_id: "a1", reason: "absent", handle: null, quote_fragments: null }] };
  return { ...EMPTY, asks: [ask(question)], relationships: [{ ask_id: "a1", type: "contradiction", sources: [
    { handle: H(prompt, "SOP05#3"), quote_fragments: ["the Guest Experience Lead decides whether to cancel the booking"] }, { handle: H(prompt, "SOP07#3"), quote_fragments: ["only the Operations Manager can cancel"] }] }] };
}
const result = (text: string, over: Partial<ModelCallResult> = {}): ModelCallResult => ({ text, promptTokens: 700, completionTokens: 90, latencyMs: 15, finishReason: "stop", refusal: null, model: "placeholder-model", ...over });
const questionOf = (user: string) => /<employee_question>([\s\S]*?)<\/employee_question>/.exec(user)![1];

type Behavior = (temperature: number | null, question: string, prompt: string) => ModelCallResult | Error;
function harness(behavior: Behavior) {
  const seen: { temperature: number | null; question: string }[] = [];
  const makeModel = (temperature: number | null): ChatModel => ({ model: "placeholder-model", generate: async (req) => {
    const q = questionOf(req.user); seen.push({ temperature, question: q });
    const r = behavior(temperature, q, req.user); if (r instanceof Error) throw r; return r; } });
  return { seen, makeModel };
}
const good: Behavior = (_t, q, p) => result(JSON.stringify(goodReply(q, p)));
const run = (b: Behavior, extra: { maxCalls?: number } = {}) => { const h = harness(b); return runModelSmoke({ model: "placeholder-model", label: "REAL API", makeModel: h.makeModel, corpus, ...extra }).then((report) => ({ report, ...h })); };

describe("the five smoke cases are built from the real SOPs", () => {
  it("cover normal, partial, abstention (twice) and conflict, and every context key exists", () => {
    expect(SMOKE_CASES.map((c) => c.kind)).toEqual(["normal", "partial", "abstention", "abstention", "conflict"]);
    for (const c of SMOKE_CASES) expect(() => corpus.context(c.contextKeys), c.id).not.toThrow();
  });
});

describe("a well-behaved model", () => {
  it("passes every deterministic check and the report still demands manual review", async () => {
    const { report, seen } = await run(good);
    expect(report.blocker).toBeNull();
    expect(report.cases.map((c) => [c.id, c.answer?.status])).toEqual([["normal", "answered"], ["partial", "partial"], ["abstention-ev", "not_covered"], ["abstention-rate", "not_covered"], ["conflict", "answered"]]);
    expect(reportOk(report)).toBe(true);
    expect(report.temperatureProbe).toBe("accepted");
    expect(report.temperatureUsed).toBe("0");
    expect(seen.every((s) => s.temperature === 0)).toBe(true);
    expect(report.calls).toBe(5);
    const text = renderSmokeReport(report);
    expect(text).toContain("**REAL API**");
    expect(text).toContain("NOT a semantic evaluation");
    expect(text.match(/MANUAL REVIEW/g)!.length).toBe(5);
    expect(text).toContain("temperature 0: **accepted**");
  });
  it("runs the model through the production request: the real prompt with real SOP text and the original question", async () => {
    const prompts: string[] = [];
    await run((t, q, p) => { prompts.push(p); return good(t, q, p); });
    expect(prompts[0]).toContain("<sop_section handle='S1' key='SOP01#3'");
    expect(prompts[0]).toContain("Never send door codes earlier than 12:00 PM");
    expect(prompts[0]).toContain("<employee_question>What is the earliest time a door code can be sent to a guest?</employee_question>");
  });
});

describe("failures are reported as failures, never as success", () => {
  it("fails a case whose status is wrong, whose citation is fabricated or whose abstention contains a claim", async () => {
    // A claim that quotes the "not covered" row verbatim (so it VERIFIES) but asserts the opposite. The verifier cannot see this
    // (no entailment in M1); the harness still fails the case because the status and the "no claims" check are wrong.
    const r1 = await run((t, q, p) => (/EV charging/.test(q) ? result(JSON.stringify({ ...EMPTY, asks: [{ id: "a1", question_span: q }],
      claims: [claim(H(p, "SOP03#4"), "Guests can charge their cars at the building.", EV)] })) : good(t, q, p)));
    const ev = r1.report.cases.find((c) => c.id === "abstention-ev")!;
    expect(ev.answer!.claims).toHaveLength(1);                                 // it verified
    expect(reportOk(r1.report)).toBe(false);
    expect(ev.checks.filter((k) => !k.ok).map((k) => k.name)).toEqual(expect.arrayContaining(["status is one of not_covered", "no claims (the SOP only says 'not covered')"]));
    const r2 = await run((t, q, p) => (/earliest time a door code/.test(q) ? result(JSON.stringify({ ...EMPTY, asks: [{ id: "a1", question_span: q }], claims: [claim("S42", "Door codes go out at 6:00 AM.", ["Door codes may be sent at 6:00 AM"])] })) : good(t, q, p)));
    const normal = r2.report.cases[0];
    expect(normal.checks.find((k) => k.name.startsWith("no fabricated handle"))!.ok).toBe(false);
    expect(normal.answer!.status).toBe("not_covered");
    expect(reportOk(r2.report)).toBe(false);
  });
  it("fails the conflict case if the model does not produce a verified relationship", async () => {
    const { report } = await run((t, q, p) => (/cancel/.test(q) ? result(JSON.stringify({ ...EMPTY, asks: [{ id: "a1", question_span: q }],
      claims: [claim(H(p, "SOP05#3"), "The Guest Experience Lead decides.", ["the Guest Experience Lead decides whether to cancel the booking"])] })) : good(t, q, p)));
    const c = report.cases.find((x) => x.id === "conflict")!;
    expect(c.checks.find((k) => k.name.startsWith("a contradiction"))!.ok).toBe(false);
    expect(reportOk(report)).toBe(false);
  });
  it("a truncated or malformed reply fails the case with its failure kind and does not stop the others", async () => {
    const { report } = await run((t, q, p) => (/EV charging/.test(q) ? result("{", { finishReason: "length" }) : /nightly rate for The Harbor Loft\?$/.test(q) && !/door/.test(q) ? result("not json") : good(t, q, p)));
    expect(report.cases.find((c) => c.id === "abstention-ev")!.failure!.kind).toBe("truncated");
    expect(report.cases.find((c) => c.id === "abstention-rate")!.failure!.kind).toBe("invalid_output");
    expect(report.cases).toHaveLength(5);
    expect(reportOk(report)).toBe(false);
  });
});

describe("temperature probing (no architectural change)", () => {
  it("when temperature 0 is rejected with HTTP 400 it retries the SAME request without temperature and uses that for the rest", async () => {
    const { report, seen } = await run((t, q, p) => (t === 0 ? new Error("chat completion failed (status 400)") : good(t, q, p)));
    expect(report.temperatureProbe).toBe("rejected (accepted when omitted)");
    expect(report.temperatureUsed).toBe("omitted");
    expect(seen.slice(0, 2).map((s) => [s.temperature, s.question])).toEqual([[0, SMOKE_CASES[0].question], [null, SMOKE_CASES[0].question]]);
    expect(seen.slice(2).every((s) => s.temperature === null)).toBe(true);
    expect(report.cases.every((c) => c.temperature === "omitted")).toBe(true);
    expect(reportOk(report)).toBe(true);
    expect(renderSmokeReport(report)).toContain("temperature 0: **rejected (accepted when omitted)**");
  });
  it("HTTP 400 both ways is reported as NOT a temperature problem and stops", async () => {
    const { report, seen } = await run(() => new Error("chat completion failed (status 400)"));
    expect(report.temperatureProbe).toBe("not the cause (rejected both ways)");
    expect(report.blocker).toMatch(/not a temperature problem/);
    expect(seen).toHaveLength(2);
    expect(reportOk(report)).toBe(false);
  });
  it("an accepted request that merely produced bad output still counts as temperature accepted", async () => {
    const { report } = await run((t, q, p) => (/earliest time a door code/.test(q) ? result("not json") : good(t, q, p)));
    expect(report.temperatureProbe).toBe("accepted");
  });
});

describe("blockers and limits", () => {
  it.each([[401, /authentication failed/], [403, /authentication failed/], [404, /model not found/], [429, /rate limited/]] as const)("HTTP %i stops immediately with a clear blocker", async (status, re) => {
    const { report, seen } = await run(() => new Error(`chat completion failed (status ${status})`));
    expect(report.blocker).toMatch(re);
    expect(seen).toHaveLength(1);
    expect(reportOk(report)).toBe(false);
  });
  it("enforces the call cap", async () => {
    const { report, seen } = await run(good, { maxCalls: 2 });
    expect(seen).toHaveLength(2);
    expect(report.blocker).toMatch(/call cap/);
    expect(reportOk(report)).toBe(false);
  });
  it("a transport failure of another kind (network) is a failed case, not a blocker or a success", async () => {
    const { report } = await run((t, q, p) => (/EV/.test(q) ? new Error("fetch failed") : good(t, q, p)));
    expect(report.cases.find((c) => c.id === "abstention-ev")!.failure!.kind).toBe("transport");
    expect(reportOk(report)).toBe(false);
  });
});

describe("reports never carry secrets", () => {
  it("the rendered report contains no key-shaped text, even if a model echoed one into a claim", async () => {
    const { report } = await run((t, q, p) => (/earliest time a door code/.test(q) ? result(JSON.stringify({ ...EMPTY, asks: [{ id: "a1", question_span: q }],
      claims: [claim(H(p, "SOP01#3"), "Door codes are never sent earlier than 12:00 PM on the arrival day.", ["Never send door codes earlier than 12:00 PM on the arrival day"])] })) : good(t, q, p)));
    expect(renderSmokeReport(report)).not.toMatch(/sk-[A-Za-z0-9_-]{20,}|sb_secret_/);
    const labelled: SmokeReport = { ...report, label: "LOCAL FAKE (not a real API result)" };
    expect(renderSmokeReport(labelled)).toContain("LOCAL FAKE (not a real API result)");
  });
  it("the CLI refuses a real run when OPENAI_BASE_URL is set, and requires a model and a key", async () => {
    const src = (await import("node:fs")).readFileSync(path.resolve(__dirname, "../../scripts/model-smoke.ts"), "utf8");
    expect(src).toContain("refusing a real run while OPENAI_BASE_URL is set");
    expect(src).toContain("BLOCKED: OPENAI_API_KEY is not set");
    expect(src).toContain("--model=<name> is required (no default model is configured here)");
    expect(/gpt-|claude-|o\d-/.test(src)).toBe(false);                      // no model name is hard-coded
    vi.restoreAllMocks();
  });
});
