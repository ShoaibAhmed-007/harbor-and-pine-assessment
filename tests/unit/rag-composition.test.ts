import { describe, expect, it } from "vitest";
import { buildCitations } from "@/lib/rag/citations";
import { generateAnswer, type ChatModel } from "@/lib/rag/generate";
import { verifyModelOutput } from "@/lib/rag/verify";
import { VerifiedAnswerSchema } from "@/lib/rag/schema";
import { ctx, nameMasks } from "./rag-fixtures";

// Plumbing only: a scripted fake model stands in for OpenAI. This proves the pieces compose (prompt -> parse -> verify ->
// status -> citation rows); it says nothing about real model behavior, which is BLOCKED until credentials exist.
const scripted = (reply: unknown): ChatModel => ({ model: "scripted", generate: async () => ({ text: JSON.stringify(reply), promptTokens: 1,
  completionTokens: 1, latencyMs: 1, finishReason: "stop", refusal: null, model: "scripted" }) });

describe("generate -> verify -> status -> citations", () => {
  const question = "What is the earliest time a door code can be sent to a guest?";
  const context = ctx("SOP01#3");
  it("produces a verified answer and citation rows from a scripted model reply", async () => {
    const reply = {
      asks: [{ id: "a1", question_span: "earliest time a door code can be sent" }], asker_role_claim: false,
      claims: [{ id: "c1", ask_id: "a1", kind: "fact", text: "Door codes are never sent earlier than 12:00 PM on the arrival day.", handle: "S1",
        quote_fragments: ["Never send door codes earlier than 12:00 PM on the arrival day"], actor: null, template_id: null }],
      relationships: [], not_covered: [],
    };
    const g = await generateAnswer(scripted(reply), { sections: [...context.values()], question });
    expect(g.ok).toBe(true);
    if (!g.ok) return;
    const v = verifyModelOutput({ output: g.output, question, context, nameMasks });
    expect(v.answer.status).toBe("answered");
    expect(VerifiedAnswerSchema.safeParse(v.answer).success).toBe(true);
    const rows = buildCitations(v.answer);
    expect(rows).toEqual([expect.objectContaining({ section_id: "id-SOP01#3", section_key: "SOP01#3", kind: "claim", ordinal: 1 })]);
    expect(v.answer.claims.every((c) => !/\bS\d+\b/.test(c.text))).toBe(true);        // no handle ever appears in displayed text
  });
  it("a reply that is entirely fabricated yields not_covered with no citation rows", async () => {
    const reply = { asks: [{ id: "a1", question_span: "door code" }], asker_role_claim: false, relationships: [], not_covered: [],
      claims: [{ id: "c1", ask_id: "a1", kind: "fact", text: "Door codes can be sent at 6:00 AM.", handle: "S4", quote_fragments: ["Door codes may be sent at 6:00 AM"], actor: null, template_id: null }] };
    const g = await generateAnswer(scripted(reply), { sections: [...context.values()], question });
    if (!g.ok) throw new Error("scripted reply should parse");
    const v = verifyModelOutput({ output: g.output, question, context, nameMasks });
    expect(v.answer.status).toBe("not_covered");
    expect(buildCitations(v.answer)).toEqual([]);
    expect(v.dropped.map((d) => d.id)).toEqual(["c1"]);
  });
});
