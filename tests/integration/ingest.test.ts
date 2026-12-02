import { describe, expect, it } from "vitest";
import { clients } from "../rls/helpers";
import { parseSopMarkdown } from "@/lib/ingest/parse";
import { applyIngestion, softDelete } from "@/lib/ingest/apply";
import { checkIndex } from "@/lib/ingest/check-index";
import type { Embedder } from "@/lib/ingest/embed";
import { fakeEmbedder } from "@/lib/ingest/embed";

// A5 versioning against a real database (hp-dev or the local stack). Uses the reserved fixture key SOP98.
const fixture = (rule: string) => `# SOP 98: Evaluation Fixture – Umbrella Loans

**Company:** Evaluation fixture (not a Harbor & Pine SOP)
**Owner of this SOP:** Evaluation harness
**Last reviewed:** 2026-12-01

---

## 1. Umbrella loans

Guests may borrow the evaluation umbrella from the fixture closet. ${rule}

## 2. Returns

Return it to the fixture closet.
`;

function countingEmbedder(): Embedder & { calls: number; texts: number } {
  const inner = fakeEmbedder();
  const e = { model: inner.model, calls: 0, texts: 0,
    async embed(t: string[]) { e.calls++; e.texts += t.length; return inner.embed(t); } };
  return e;
}

describe("ingestion versioning", () => {
  it("creates, skips, versions with embedding reuse, soft-deletes and re-adds", async () => {
    const { admin } = await clients();
    await softDelete(admin, ["SOP98"]);
    try {
    const env = "development" as const;
    const v1 = parseSopMarkdown(fixture("Loans are limited to 2 days."), "98-eval-umbrella-fixture.md");
    const e1 = countingEmbedder();
    const first = await applyIngestion(admin, [v1], { env, embedder: e1, source: "folder" });
    expect(first.errors).toEqual([]);

    const again = await applyIngestion(admin, [v1], { env, embedder: e1, source: "folder" });
    expect(again.unchanged).toEqual(["SOP98"]);
    expect(again.run_id).toBeUndefined();

    const e2 = countingEmbedder();
    const v2 = parseSopMarkdown(fixture("Loans are limited to 3 days."), "98-eval-umbrella-fixture.md");
    const edit = await applyIngestion(admin, [v2], { env, embedder: e2, source: "editor" });
    expect(edit.changed).toEqual(["SOP98"]);
    expect(edit.section_diff.SOP98.changed).toEqual(["SOP98#1"]);
    expect(e2.texts).toBe(1);                 // only the edited section is embedded
    expect(edit.reused).toBe(2);              // #0 and #2 reuse stored embeddings

    const { data: rows } = await admin.from("sop_documents").select("version, status").eq("doc_key", "SOP98")
      .order("version", { ascending: false }).limit(2);
    expect(rows![0].status).toBe("active");
    expect(rows![1].status).toBe("superseded");
    const { data: active } = await admin.from("sop_sections").select("content_md").eq("is_active", true)
      .eq("section_key", "SOP98#1");
    expect(active).toHaveLength(1);
    expect(active![0].content_md).toContain("3 days");

    await softDelete(admin, ["SOP98"]);
    const { count } = await admin.from("sop_sections").select("id", { count: "exact", head: true })
      .eq("is_active", true).like("section_key", "SOP98#%");
    expect(count).toBe(0);

    const readd = await applyIngestion(admin, [v2], { env, embedder: countingEmbedder(), source: "upload" });
    expect(readd.changed).toEqual(["SOP98"]);  // delete-then-re-add creates the next version
    const { data: top } = await admin.from("sop_documents").select("version, status").eq("doc_key", "SOP98")
      .order("version", { ascending: false }).limit(1);
    expect(top![0].status).toBe("active");
    expect(top![0].version).toBe(rows![0].version + 1);

    expect(await checkIndex(admin, env)).toEqual([]);
    } finally { await softDelete(admin, ["SOP98"]); }                              // cleanup runs even when an assertion fails
  });

  it("refuses reserved keys in production and fake embeddings in production", async () => {
    const { admin } = await clients();
    const v = parseSopMarkdown(fixture("x"), "98.md");
    const plan = await applyIngestion(admin, [v], { env: "production", embedder: { model: "real", embed: async () => [] },
      source: "upload", dryRun: true });
    expect(plan.errors.join(" ")).toMatch(/reserved for evaluation fixtures/);
    await expect(applyIngestion(admin, [v], { env: "production", embedder: fakeEmbedder(), source: "upload" }))
      .rejects.toThrow(/fake embeddings/);
  });
});
