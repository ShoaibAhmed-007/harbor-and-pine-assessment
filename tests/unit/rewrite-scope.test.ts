import { beforeEach, describe, expect, it } from "vitest";
import { buildRewriteHistory } from "@/lib/chat/history";
import { handleChat } from "@/lib/chat/handler";
import { clearNameMaskCache } from "@/lib/rag/masks";
import { makeDeps, makeUserClient, post } from "./chat-fixtures";
import { scriptedVerifier } from "./verifier-fixtures";

// M2: a follow-up rewrite for a scoped request never sees an assistant answer from another property, from All properties, or from before scoping.
beforeEach(() => clearNameMaskCache());
const SID = "33333333-3333-4333-8333-333333333333";
const ans = (property?: string) => ({ status: "answered", ...(property ? { property_scope: property } : {}) });
// newest first, as the handler reads them
const rows = [
  { id: "m6", role: "assistant", status: "answered", content: "HARBOR-ANSWER-SENTINEL", answer: ans("harbor-loft") },
  { id: "m5", role: "user", status: null, content: "q-harbor" },
  { id: "m4", role: "assistant", status: "answered", content: "BELLVIEW-ANSWER-SENTINEL", answer: ans("bellview-tower-1207") },
  { id: "m3", role: "user", status: null, content: "q-bellview" },
  { id: "m2", role: "assistant", status: "answered", content: "ALL-OR-LEGACY-ANSWER-SENTINEL", answer: ans() },
  { id: "m1", role: "user", status: null, content: "q-all" },
];
const texts = (h: { content: string }[]) => h.map((m) => m.content);

describe("buildRewriteHistory", () => {
  it("scoped: keeps the employee's questions and only answers stored under the SAME property", () => {
    const h = buildRewriteHistory(rows.slice(0, 4), { property: "harbor-loft", max: 4 });
    expect(texts(h)).toEqual(["q-bellview", "q-harbor", "HARBOR-ANSWER-SENTINEL"]);   // oldest first; the Bellview answer is gone
    expect(texts(buildRewriteHistory(rows.slice(0, 4), { property: "bellview-tower-1207", max: 4 }))).toEqual(["q-bellview", "BELLVIEW-ANSWER-SENTINEL", "q-harbor"]);
  });
  it("scoped: an answer stored under All properties or before scoping (no stored scope) is treated as unknown and withheld", () => {
    const h = buildRewriteHistory(rows.slice(2), { property: "harbor-loft", max: 4 });
    expect(texts(h).join(" ")).not.toContain("ALL-OR-LEGACY-ANSWER-SENTINEL");
    expect(texts(h).join(" ")).not.toContain("BELLVIEW-ANSWER-SENTINEL");
    expect(texts(h)).toEqual(["q-all", "q-bellview"]);
  });
  it("a stored property_scope of 'all' or an unknown value never matches a specific property", () => {
    const odd = [{ id: "a", role: "assistant", status: "answered", content: "X-SENTINEL", answer: ans("all") }, { id: "b", role: "assistant", status: "answered", content: "Y-SENTINEL", answer: { property_scope: "<script>" } }];
    expect(buildRewriteHistory(odd, { property: "oak-street-cottage", max: 4 })).toEqual([]);
  });
  it("unscoped (All properties or no property): the history is exactly what it was before, assistant answers included", () => {
    for (const property of [undefined, "all"]) expect(texts(buildRewriteHistory(rows.slice(0, 4), { property, max: 4 }))).toEqual(["q-bellview", "BELLVIEW-ANSWER-SENTINEL", "q-harbor", "HARBOR-ANSWER-SENTINEL"]);
  });
  it("still excludes the current turn's own message and error turns, and caps at max", () => {
    const withError = [{ id: "cur", role: "user", content: "current" }, { id: "e", role: "assistant", status: "error", content: "ERR" }, ...rows];
    const h = buildRewriteHistory(withError, { excludeId: "cur", property: "harbor-loft", max: 2 });
    expect(texts(h)).toEqual(["q-harbor", "HARBOR-ANSWER-SENTINEL"]);
  });
});

describe("through the chat handler and the real rewrite request", () => {
  const run = async (property?: string, data = rows) => {
    const verifier = scriptedVerifier(undefined, (i) => JSON.stringify({ standalone_query: i.latest_question }));
    const { deps } = makeDeps({ verifier, user: makeUserClient({ messagesData: data, hybridKeys: ["SOP01#3"] }) });
    const res = await handleChat(post({ question: "and what about the fee?", session_id: SID, ...(property ? { property } : {}) }), deps);
    expect(res.status).toBe(200);
    return verifier.rewriteCalls.map((c) => c.user).join("\n");
  };
  it("a Harbor Loft follow-up: the Bellview answer and the unscoped answer never reach the rewrite model", async () => {
    const sent = await run("harbor-loft", rows.slice(0, 4));
    expect(sent).toContain("HARBOR-ANSWER-SENTINEL");
    expect(sent).not.toContain("BELLVIEW-ANSWER-SENTINEL");
    const sent2 = await run("harbor-loft", rows.slice(2));
    expect(sent2).not.toContain("ALL-OR-LEGACY-ANSWER-SENTINEL");
    expect(sent2).toContain("q-all");
  });
  it("a Bellview follow-up sees the Bellview answer but not the Harbor Loft one", async () => {
    const sent = await run("bellview-tower-1207", rows.slice(0, 4));
    expect(sent).toContain("BELLVIEW-ANSWER-SENTINEL"); expect(sent).not.toContain("HARBOR-ANSWER-SENTINEL");
  });
  it("without a property the rewrite sees all of it, as before", async () => {
    const sent = await run(undefined, rows.slice(0, 4));
    expect(sent).toContain("HARBOR-ANSWER-SENTINEL"); expect(sent).toContain("BELLVIEW-ANSWER-SENTINEL");
  });
  it("when nothing safe remains the rewrite is simply not called and the raw question is used", async () => {
    const onlyOther = [{ id: "m4", role: "assistant", status: "answered", content: "BELLVIEW-ANSWER-SENTINEL", answer: ans("bellview-tower-1207") }];
    expect(await run("harbor-loft", onlyOther)).toBe("");
  });
});
