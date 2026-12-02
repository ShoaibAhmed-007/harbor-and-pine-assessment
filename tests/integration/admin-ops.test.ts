import { describe, expect, it } from "vitest";
import { clients } from "../rls/helpers";
import { fakeEmbedder } from "@/lib/ingest/embed";
import { validateUploads } from "@/lib/ingest/upload";
import { buildPreview } from "@/lib/ingest/preview";
import { DocumentNotActive, commitUploads, softDeleteDocument } from "@/lib/ingest/admin-ops";
import { checkIndex } from "@/lib/ingest/check-index";
import { softDelete } from "@/lib/ingest/apply";
import { getDocumentDetail, listDocuments, listRuns } from "@/lib/admin/queries";

// M3 admin operations against a real database (LOCAL STACK ONLY: tests/guard/local-only.ts refuses any remote target).
// Mirrors the M3 lifecycle (SPEC G33/G34 shape) with the reserved fixture key SOP98: preview, commit, edit, soft delete and
// re-add, with check-index after every operation. The same operations on hp-dev are a separately authorized step.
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
const upload = (text: string) => [{ name: "98-eval-umbrella-fixture.md", bytes: new TextEncoder().encode(text) }];
const env = "development" as const;

describe("admin operations (preview, commit, edit, soft delete, re-add)", () => {
  it("runs the whole M3 lifecycle and keeps the index healthy after every operation", async () => {
    const { admin } = await clients();
    await softDelete(admin, ["SOP98"]);
    try {
      const embedder = fakeEmbedder();
      const healthy = async () => expect(await checkIndex(admin, env)).toEqual([]);

      const v1 = validateUploads(upload(fixture("Loans are limited to 2 days.")), env);
      const p1 = await buildPreview(admin, v1, env);
      expect(p1.counts.added + p1.counts.changed).toBe(1);      // "added" on a fresh database; "changed" (a new version) if SOP98 has history
      const c1 = await commitUploads(admin, v1, { env, embedder, adminId: null as unknown as string, source: "upload", token: p1.token! });
      expect([...c1.added, ...c1.changed]).toEqual(["SOP98"]);
      await healthy();

      const same = await buildPreview(admin, validateUploads(upload(fixture("Loans are limited to 2 days.")), env), env);
      expect(same.counts).toEqual({ added: 0, changed: 0, unchanged: 1 });

      const v2 = validateUploads(upload(fixture("Loans are limited to 3 days.")), env);
      const p2 = await buildPreview(admin, v2, env);
      expect(p2.documents[0].section_diff?.changed).toEqual(["SOP98#1"]);
      const c2 = await commitUploads(admin, v2, { env, embedder, adminId: null as unknown as string, source: "editor", token: p2.token! });
      expect(c2.changed).toEqual(["SOP98"]);
      expect(c2.embedded).toBe(1);
      await healthy();

      const docs = await listDocuments(admin);
      const detail = await getDocumentDetail(admin, "SOP98");
      expect(docs.find((d) => d.doc_key === "SOP98")).toMatchObject({ version: detail!.latest_version, status: "active" });
      expect(detail!.versions[0]).toMatchObject({ status: "active" });
      expect(detail!.versions[1]).toMatchObject({ status: "superseded", version: detail!.versions[0].version - 1 });
      expect(detail?.raw_markdown).toContain("3 days");

      await softDeleteDocument(admin, "SOP98", null as unknown as string);
      await healthy();
      expect((await listDocuments(admin)).find((d) => d.doc_key === "SOP98")?.status).toBe("deleted");
      await expect(softDeleteDocument(admin, "SOP98", null as unknown as string)).rejects.toBeInstanceOf(DocumentNotActive);

      const p3 = await buildPreview(admin, v2, env);
      expect(p3.counts.changed).toBe(1);                     // a deleted document that is uploaded again is a new version
      const c3 = await commitUploads(admin, v2, { env, embedder, adminId: null as unknown as string, source: "upload", token: p3.token! });
      expect(c3.changed).toEqual(["SOP98"]);
      expect((await getDocumentDetail(admin, "SOP98"))?.latest_version).toBe(detail!.latest_version + 1);   // the soft delete adds no version; the re-add is the next one
      await healthy();

      const sources = (await listRuns(admin)).map((r) => r.source);
      expect(sources).toEqual(expect.arrayContaining(["upload", "editor", "delete"]));
    } finally { await softDelete(admin, ["SOP98"]); }
  });
});
