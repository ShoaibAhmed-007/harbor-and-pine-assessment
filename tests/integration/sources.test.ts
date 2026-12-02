import { beforeAll, describe, expect, it } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { clients } from "../rls/helpers";
import { parseSopMarkdown } from "@/lib/ingest/parse";
import { applyIngestion, softDelete } from "@/lib/ingest/apply";
import { fakeEmbedder } from "@/lib/ingest/embed";
import { getSources } from "@/lib/chat/sources";
import { finishTurn, startTurn } from "@/lib/chat/persist";

// Source-card data against the LOCAL stack with real RLS. Uses the reserved fixture SOP98 (never ingested outside tests).
const LOCAL = Boolean(process.env.TEST_JWT_SECRET);
const fixture = (rule: string) => `# SOP 98: Evaluation Fixture – Umbrella Loans

**Company:** Evaluation fixture (not a Harbor & Pine SOP)
**Owner of this SOP:** Evaluation harness
**Last reviewed:** 2026-12-01

---

## 1. Umbrella loans

Guests may borrow the evaluation umbrella from the fixture closet. ${rule}
`;

describe.skipIf(!LOCAL)("GET /api/sources data: current, updated since, removed (local stack)", () => {
  let admin: SupabaseClient, a: SupabaseClient, b: SupabaseClient, aId: string;
  beforeAll(async () => { ({ admin, a, b, aId } = await clients()); });

  const sectionId = async () => (await admin.from("sop_sections").select("id").eq("section_key", "SOP98#1").eq("is_active", true).single()).data!.id as string;

  it("reports a superseded citation as 'updated since', hides superseded text from users without a citation, and reports 'removed' after a soft delete", async () => {
    await softDelete(admin, ["SOP98"]);
    let sessionId: string | null = null;
    try {
    const env = "development" as const;
    await applyIngestion(admin, [parseSopMarkdown(fixture("Loans are limited to 2 days."), "98-eval-umbrella-fixture.md")], { env, embedder: fakeEmbedder(), source: "folder" });
    const v1 = await sectionId();

    // user A cites v1 (through the trusted functions, as the API does)
    const t = await startTurn(admin, { userId: aId, sessionId: null, question: "umbrella loans" });
    sessionId = t.sessionId;
    await finishTurn(admin, { user_id: aId, session_id: t.sessionId, user_message_id: t.userMessageId, status: "answered", content: "x", answer: {}, llm_calls: [],
      citations: [{ section_id: v1, section_key: "SOP98#1", kind: "claim", quote_fragments: ["Loans are limited to 2 days."], verification: {}, ordinal: 1 }] });

    const live = await getSources(a, [v1]);
    expect(live).toHaveLength(1);
    expect(live[0]).toMatchObject({ section_key: "SOP98#1", is_active: true, doc: { doc_key: "SOP98", owner: "Evaluation harness", last_reviewed: "2026-12-01", version: expect.any(Number) }, currency: { state: "current" } });
    expect(live[0].heading_path.at(-1)).toBe("1. Umbrella loans");
    expect(live[0].content_md).toContain("2 days");
    expect((await getSources(b, [v1])).map((s) => s.currency.state)).toEqual(["current"]);       // active sections are visible to every signed-in user

    // v2 supersedes v1
    await applyIngestion(admin, [parseSopMarkdown(fixture("Loans are limited to 3 days."), "98-eval-umbrella-fixture.md")], { env, embedder: fakeEmbedder(), source: "editor" });
    const v2 = await sectionId();
    expect(v2).not.toBe(v1);
    const updated = await getSources(a, [v1]);
    expect(updated[0]).toMatchObject({ is_active: false, content_md: expect.stringContaining("2 days"), currency: { state: "updated", current_section_id: v2 } });
    expect(await getSources(b, [v1])).toEqual([]);                                                 // no citation, so the old text stays hidden (RLS)
    expect((await getSources(a, [v2]))[0].content_md).toContain("3 days");

    // soft delete: no active section carries the key any more
    await softDelete(admin, ["SOP98"]);
    const removed = await getSources(a, [v1, v2]);
    expect(removed.find((s) => s.id === v1)!.currency).toEqual({ state: "removed", current_section_id: null });
    expect(await getSources(b, [v1, v2])).toEqual([]);

    } finally {                                                                   // cleanup runs even when an assertion above fails
      if (sessionId) await admin.from("chat_sessions").delete().eq("id", sessionId);
      await softDelete(admin, ["SOP98"]);
    }
  });

  it("returns nothing for unknown ids", async () => {
    expect(await getSources(a, ["00000000-0000-4000-8000-000000000000"])).toEqual([]);
  });
});
