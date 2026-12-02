import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { NextResponse } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import { clients } from "../rls/helpers";
import { fakeEmbedder } from "@/lib/ingest/embed";
import { checkIndex } from "@/lib/ingest/check-index";
import { softDelete } from "@/lib/ingest/apply";
import { getDocumentDetail, listDocuments, listRuns } from "@/lib/admin/queries";
import { handleCommit, handleDelete, handleDocumentDetail, handleListDocuments, handleListRuns, handlePreview, type AdminDeps } from "@/lib/admin/handler";

// The M3 admin API against a real database (LOCAL STACK ONLY: tests/guard/local-only.ts refuses any remote target).
// Authentication is replaced by the same role lookup requireAdmin performs after getUser (profiles.role read through the
// user-scoped client, so RLS applies); Supabase Auth itself does not exist on the local stack. Embeddings are the deterministic
// fake. Test user A is promoted to admin for the duration of the file and restored afterwards; user B stays a normal user.
const key = "SOP98";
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
const enc = (s: string) => new TextEncoder().encode(s);

let admin: SupabaseClient, a: SupabaseClient, b: SupabaseClient, aId: string, bId: string;
const asRole = (supabase: SupabaseClient, id: string) => async () => {
  const r = await supabase.from("profiles").select("role").eq("id", id).single();      // exactly what requireAdmin does after getUser()
  if (r.error || r.data?.role !== "admin") return { error: NextResponse.json({ error: "forbidden" }, { status: 403 }) as Response };
  return { user: { id }, supabase };
};
const deps = (who: "a" | "b", over: Partial<AdminDeps> = {}): AdminDeps => ({
  authenticate: who === "a" ? asRole(a, aId) : asRole(b, bId), admin: () => admin, embedder: () => fakeEmbedder(), env: () => "development",
  commitLimit: 1000, log: () => undefined, ...over,
});
const upload = (files: { name: string; text: string }[], token?: string) => {
  const fd = new FormData();
  for (const f of files) fd.append("files", new File([enc(f.text) as BlobPart], f.name, { type: "text/markdown" }));
  if (token) fd.append("token", token);
  return new Request("http://localhost/api/admin/x", { method: "POST", body: fd });
};
const json = (body: unknown) => new Request("http://localhost/api/admin/x", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
const count = async (table: string) => (await admin.from(table).select("id", { count: "exact", head: true })).count ?? 0;
const healthy = async () => expect(await checkIndex(admin, "development")).toEqual([]);
const FILE = "98-eval-umbrella-fixture.md";
async function commit(text: string, d = deps("a")) {
  const p = await (await handlePreview(upload([{ name: FILE, text }]), d)).json();
  return handleCommit(upload([{ name: FILE, text }], p.token), d);
}

beforeAll(async () => {
  ({ admin, a, b, aId, bId } = await clients());
  await softDelete(admin, [key]);
  const r = await admin.from("profiles").update({ role: "admin" }).eq("id", aId);
  expect(r.error).toBeNull();
  await admin.from("rate_limits").delete().like("key", "admin:h:%");
});
afterAll(async () => {
  await softDelete(admin, [key]);
  await admin.from("profiles").update({ role: "user" }).in("id", [aId, bId]);
  await admin.from("rate_limits").delete().like("key", "admin:h:%");
});

describe("authorization against the real database", () => {
  it("the role lookup recognizes the admin and not the normal user; a normal user sees only their own profile", async () => {
    expect((await a.from("profiles").select("role").eq("id", aId).single()).data?.role).toBe("admin");
    expect((await b.from("profiles").select("role").eq("id", bId).single()).data?.role).toBe("user");
    expect((await b.from("profiles").select("id").eq("id", aId)).data).toEqual([]);          // RLS hides the admin's row from B
    expect((await a.from("profiles").select("id").eq("id", bId)).data).toHaveLength(1);       // an admin can read any profile
  });

  it("every admin handler returns 403 for the normal user, and the database is unchanged", async () => {
    await commit(fixture("Loans are limited to 2 days."));                                     // something exists for B to try to touch
    const before = { docs: await count("sop_documents"), runs: await count("ingestion_runs"), limits: await count("rate_limits") };
    const text = fixture("Loans are limited to 9 days.");
    const results = [
      await handleListDocuments(deps("b")), await handleListRuns(deps("b")), await handleDocumentDetail(deps("b"), key),
      await handlePreview(upload([{ name: FILE, text }]), deps("b")), await handleCommit(upload([{ name: FILE, text }], "t"), deps("b")),
      await handleDelete(json({ confirm_key: key }), deps("b"), key),
    ];
    for (const r of results) { expect(r.status).toBe(403); expect(await r.json()).toEqual({ error: "forbidden" }); }
    expect({ docs: await count("sop_documents"), runs: await count("ingestion_runs"), limits: await count("rate_limits") }).toEqual(before);
    const active = await admin.from("sop_documents").select("status").eq("doc_key", key).eq("status", "active");
    expect(active.data).toHaveLength(1);                                                       // not deleted
  });

  it("RLS: a normal user cannot read ingestion runs or inactive documents; the admin can", async () => {
    await softDelete(admin, [key]);
    expect(await listRuns(b)).toEqual([]);
    expect((await listRuns(a)).length).toBeGreaterThan(0);
    expect(await getDocumentDetail(b, key)).toBeNull();                                        // all versions are inactive: invisible to B
    expect((await getDocumentDetail(a, key))?.versions.length).toBeGreaterThan(0);
    expect((await listDocuments(b)).some((d) => d.doc_key === key)).toBe(false);
    expect((await listDocuments(a)).find((d) => d.doc_key === key)?.status).toBe("deleted");
  });

  it("service-only functions are not callable by an admin-role user (the secret-key client does the writes)", async () => {
    expect((await a.rpc("apply_ingestion", { payload: { documents: [], deletes: [] } })).error).not.toBeNull();
    expect((await a.rpc("rate_limit_hit", { p_key: "admin:h:x", p_limit: 1, p_window_seconds: 60 })).error).not.toBeNull();
    expect((await a.from("sop_documents").insert({ doc_key: "SOP97", title: "x", version: 1, content_hash: "h", raw_markdown: "x", status: "active" })).error).not.toBeNull();
  });
});

describe("upload, preview, commit, edit, soft delete and re-add through the real handlers", () => {
  it("runs the lifecycle with check-index after every operation", async () => {
    await softDelete(admin, [key]);
    const d = deps("a");
    const v1 = fixture("Loans are limited to 2 days.");

    const p1 = await (await handlePreview(upload([{ name: FILE, text: v1 }]), d)).json();
    expect(p1).toMatchObject({ can_commit: true, counts: { changed: 1 } });                    // an earlier deleted version exists, so this is a new version
    const docsBeforeCommit = await count("sop_documents");
    expect(await count("sop_documents")).toBe(docsBeforeCommit);                               // preview wrote nothing
    const c1 = await handleCommit(upload([{ name: FILE, text: v1 }], p1.token), d);
    expect(c1.status).toBe(200);
    expect(await count("sop_documents")).toBe(docsBeforeCommit + 1);
    await healthy();

    const same = await (await handlePreview(upload([{ name: FILE, text: v1 }]), d)).json();    // zero-change re-upload
    expect(same.counts).toEqual({ added: 0, changed: 0, unchanged: 1 });
    const noop = await handleCommit(upload([{ name: FILE, text: v1 }], same.token), d);
    expect(noop.status).toBe(200);
    expect(await count("sop_documents")).toBe(docsBeforeCommit + 1);                           // nothing new
    await healthy();

    // Editor: preview, then save as a new version through the JSON path.
    const v2 = fixture("Loans are limited to 3 days.");
    const ep = await (await handlePreview(json({ doc_key: key, filename: FILE, markdown: v2 }), d)).json();
    expect(ep.documents[0].section_diff.changed).toEqual([`${key}#1`]);
    const es = await handleCommit(json({ doc_key: key, filename: FILE, markdown: v2, token: ep.token }), d);
    expect(es.status).toBe(200);
    expect((await es.json()).embedded).toBe(1);                                                // only the edited section is embedded
    const detail = await (await handleDocumentDetail(d, key)).json();
    expect(detail.document.raw_markdown).toContain("3 days");
    expect(detail.document.versions[0]).toMatchObject({ status: "active", created_by_email: expect.stringContaining("@") });
    expect(detail.document.versions[1].status).toBe("superseded");
    const active = await admin.from("sop_sections").select("content_md").eq("is_active", true).eq("section_key", `${key}#1`);
    expect(active.data).toHaveLength(1);                                                       // old section inactive, new section active
    expect(active.data![0].content_md).toContain("3 days");
    await healthy();

    // Explicit soft delete.
    const noConfirm = await handleDelete(json({ confirm_key: "SOP00" }), d, key);
    expect(noConfirm.status).toBe(400);
    const del = await handleDelete(json({ confirm_key: key }), d, key);
    expect(del.status).toBe(200);
    expect(((await admin.from("sop_sections").select("id", { count: "exact", head: true }).eq("is_active", true).like("section_key", `${key}#%`)).count)).toBe(0);
    expect((await handleDelete(json({ confirm_key: key }), d, key)).status).toBe(409);         // already deleted
    await healthy();

    // Re-add: the next version, active again.
    const before = (await getDocumentDetail(a, key))!.latest_version;
    const re = await commit(v2);
    expect(re.status).toBe(200);
    const after = await getDocumentDetail(a, key);
    expect(after).toMatchObject({ latest_version: before + 1, status: "active" });
    await healthy();

    const runs = await (await handleListRuns(d)).json();
    expect(runs.runs.map((r: { source: string }) => r.source)).toEqual(expect.arrayContaining(["upload", "editor", "delete"]));
    expect(runs.runs[0].admin_email).toContain("@");
    const docs = await (await handleListDocuments(d)).json();
    expect(docs.documents.find((x: { doc_key: string }) => x.doc_key === key)).toMatchObject({ status: "active", section_count: 3 });
  });

  it("rejected uploads and a stale token change nothing in the database", async () => {
    const d = deps("a");
    const snap = async () => ({ docs: await count("sop_documents"), secs: await count("sop_sections"), runs: await count("ingestion_runs") });
    const before = await snap();
    const bad = [
      [{ name: "notes.txt", text: "hi" }], [{ name: FILE, text: "## 1. A\n\nno title\n" }], [{ name: FILE, text: "# SOP 98: T\n\nonly a preamble\n" }],
      [{ name: FILE, text: fixture("x") }, { name: "x.txt", text: "y" }],
    ];
    for (const files of bad) expect((await handleCommit(upload(files, "t"), d)).status).toBe(422);
    const stale = await handleCommit(upload([{ name: FILE, text: fixture("a different rule") }], "stale-token"), d);
    expect(stale.status).toBe(409);
    expect(await snap()).toEqual(before);
    await healthy();
  });
});

describe("rate limiting against the real database", () => {
  it("previews are not counted; commits and deletes are, per admin, and the limit returns 429 with Retry-After", async () => {
    await admin.from("rate_limits").delete().like("key", "admin:h:%");
    const d = deps("a", { commitLimit: 3 });
    const bucket = async () => (await admin.from("rate_limits").select("count").eq("key", `admin:h:${aId}`)).data?.[0]?.count ?? 0;
    for (let i = 0; i < 5; i++) await handlePreview(upload([{ name: FILE, text: fixture(`rule ${i}`) }]), d);
    expect(await bucket()).toBe(0);                                                            // previews never touch the bucket

    expect((await commit(fixture("limit test 1"), d)).status).toBe(200);
    expect((await commit(fixture("limit test 2"), d)).status).toBe(200);
    expect((await commit(fixture("limit test 3"), d)).status).toBe(200);
    expect(await bucket()).toBe(3);
    const before = (await getDocumentDetail(a, key))!.latest_version;
    const blocked = await commit(fixture("limit test 4"), d);
    expect(blocked.status).toBe(429);
    expect(Number(blocked.headers.get("Retry-After"))).toBeGreaterThan(0);
    expect((await getDocumentDetail(a, key))!.latest_version).toBe(before);                    // the refused commit applied nothing
    expect((await handleDelete(json({ confirm_key: key }), d, key)).status).toBe(429);         // deletes share the bucket
    expect((await getDocumentDetail(a, key))!.status).toBe("active");
    expect((await handlePreview(upload([{ name: FILE, text: fixture("still allowed") }]), d)).status).toBe(200);   // previews stay available

    // Buckets are per admin: promote B temporarily; B has a fresh allowance.
    await admin.from("profiles").update({ role: "admin" }).eq("id", bId);
    try {
      const db = deps("b", { commitLimit: 3 });
      expect((await commit(fixture("limit test 5"), db)).status).toBe(200);
      expect((await admin.from("rate_limits").select("count").eq("key", `admin:h:${bId}`)).data?.[0]?.count).toBe(1);
    } finally { await admin.from("profiles").update({ role: "user" }).eq("id", bId); }
    await healthy();
  });
});
