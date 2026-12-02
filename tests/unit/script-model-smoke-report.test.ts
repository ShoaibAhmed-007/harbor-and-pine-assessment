import path from "node:path";
import { describe, expect, it } from "vitest";
import { loadSmokeCorpus } from "../../scripts/smoke-corpus";
import { renderSmokeReport, reportOk, runModelSmoke } from "../../scripts/model-smoke-lib";
import type { ChatModel, ModelCallResult } from "@/lib/rag/generate";

// R1-D: the model-smoke report shows quote fragments, relationship labels and shadow-check outcomes. Scripted model: no network, no key.
// The scripted conflict reply has the structure of the F1 failure (complementary label, scope-qualified claims).
const corpus = loadSmokeCorpus(path.resolve(__dirname, "../../sops"));
const handleOf = (prompt: string, key: string) => new RegExp(`handle='(S\\d+)' key='${key}'`).exec(prompt)?.[1] ?? "S99";
const result = (text: string): ModelCallResult => ({ text, promptTokens: 700, completionTokens: 90, latencyMs: 15, finishReason: "stop", refusal: null, model: "placeholder-model" });
const GEL = "the Guest Experience Lead decides whether to cancel the booking", VA = "The VA never cancels on their own", OPS = "only the Operations Manager can cancel";
function conflictReply(prompt: string) {
  const s1 = handleOf(prompt, "SOP05#3"), s2 = handleOf(prompt, "SOP07#3");
  return { asks: [{ id: "a1", question_span: "Who is allowed to cancel a guest's booking?" }], asker_role_claim: false,
    claims: [
      { id: "c1", ask_id: "a1", kind: "authority", text: "The Guest Experience Lead decides whether to cancel a booking for a failed deposit hold.", handle: s1, quote_fragments: [GEL], actor: "Guest Experience Lead", template_id: null },
      { id: "c3", ask_id: "a1", kind: "exception", text: "The VA never cancels on their own under the deposit-hold procedure.", handle: s1, quote_fragments: [VA], actor: null, template_id: null },
      { id: "c4", ask_id: "a1", kind: "authority", text: "Only the Operations Manager can cancel a booking under the flagged-booking procedure.", handle: s2, quote_fragments: [OPS], actor: "Operations Manager", template_id: null },
    ],
    relationships: [{ ask_id: "a1", type: "complementary", sources: [{ handle: s1, quote_fragments: [GEL] }, { handle: s2, quote_fragments: [OPS] }] }], not_covered: [] };
}
const model: ChatModel = { model: "placeholder-model", generate: async (req) => {
  if (/cancel a guest's booking/.test(req.user)) return result(JSON.stringify(conflictReply(req.user)));
  return result(JSON.stringify({ asks: [], asker_role_claim: false, claims: [], relationships: [], not_covered: [] }));
} };

describe("model-smoke report (R1-D)", () => {
  const run = () => runModelSmoke({ model: "placeholder-model", label: "REAL API", makeModel: () => model, corpus, maxCalls: 8 });
  it("prints quote fragments, the relationship label with its sources, and the shadow outcomes for the F1-shaped conflict", async () => {
    const report = await run();
    const text = renderSmokeReport(report);
    const conflict = text.slice(text.indexOf("### conflict:"));
    expect(conflict).toContain(`quote: "${GEL}"`);
    expect(conflict).toContain(`quote: "${OPS}"`);
    expect(conflict).toContain("- relationship complementary: SOP05#3 vs SOP07#3 (no banner)");
    expect(conflict).toContain("SHADOW CHECKS (report only: NOT enforced");
    expect(conflict).toContain("would FORCE an ambiguity relationship");
    expect(conflict).toContain("would DROP");
    expect(conflict).toContain("under the deposit-hold procedure");
    expect(conflict).toContain("terms with no support in the quote or actor:");
  });
  it("the shadow section never changes the verdict: the F1-shaped conflict still fails exactly its two deterministic checks", async () => {
    const report = await run();
    const c = report.cases.find((x) => x.id === "conflict")!;
    expect(c.answer?.relationships[0]).toMatchObject({ type: "complementary", recommendation: null });
    expect(c.answer?.status).toBe("answered");
    expect(c.checks.filter((k) => !k.ok).map((k) => k.name)).toEqual(["a contradiction or ambiguity relationship was verified", "server recommendation present"]);
    expect(reportOk(report)).toBe(false);
    expect(c.shadow?.authority_conflicts?.[0].proposed).toBe("force_ambiguity");
  });
  it("a case that failed to produce an answer carries no shadow section, and the report still renders", async () => {
    const bad: ChatModel = { model: "placeholder-model", generate: async () => result("not json") };
    const report = await runModelSmoke({ model: "placeholder-model", label: "REAL API", makeModel: () => bad, corpus, maxCalls: 8 });
    expect(report.cases.every((c) => c.shadow === null)).toBe(true);
    expect(renderSmokeReport(report)).not.toContain("SHADOW CHECKS");
  });
  it("tells the operator to set OPENAI_CHAT_TEMPERATURE=omit when temperature 0 was rejected", async () => {
    const rejecting = (t: number | null): ChatModel => ({ model: "placeholder-model", generate: async (req) => {
      if (t === 0) throw new Error("chat completion failed (status 400)");
      return model.generate(req);
    } });
    const report = await runModelSmoke({ model: "placeholder-model", label: "REAL API", makeModel: rejecting, corpus, maxCalls: 8 });
    expect(report.temperatureProbe).toBe("rejected (accepted when omitted)");
    expect(renderSmokeReport(report)).toContain("OPENAI_CHAT_TEMPERATURE=omit");
  });
});
