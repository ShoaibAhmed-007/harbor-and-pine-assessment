import { describe, expect, it, vi } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import type { SupabaseClient } from "@supabase/supabase-js";
import { sanitizeFilename, textToUploadBytes, validateUploads, type UploadInput } from "@/lib/ingest/upload";
import { buildPreview, previewToken } from "@/lib/ingest/preview";
import { IngestRejected, PreviewMismatch, DocumentNotActive, DocumentNotFound, commitUploads, softDeleteDocument } from "@/lib/ingest/admin-ops";
import { fakeEmbedder } from "@/lib/ingest/embed";
import { parseSopMarkdown } from "@/lib/ingest/parse";
import { UPLOAD_LIMITS } from "@/lib/shared/admin";
import { chain } from "./chat-fixtures";

const SOPS = path.resolve(__dirname, "../../sops");
const enc = (s: string) => new TextEncoder().encode(s);
const realFiles = (): UploadInput[] => readdirSync(SOPS).filter((f) => f.endsWith(".md")).sort()
  .map((f) => ({ name: f, bytes: new Uint8Array(readFileSync(path.join(SOPS, f))) }));
const doc = (n: string, extra = "") => `# SOP ${n}: Test document\n\n**Owner of this SOP:** Ops\n\n## 1. Rules\n\nRule text ${extra}\n`;

describe("sanitizeFilename", () => {
  it("strips paths, control and bidi characters and caps the length", () => {
    expect(sanitizeFilename("../../etc/passwd.md")).toBe("passwd.md");
    expect(sanitizeFilename("C:\\x\\y\\05-a.md")).toBe("05-a.md");
    expect(sanitizeFilename("a\u202Eb\u0007c.md")).toBe("abc.md");
    expect(sanitizeFilename("")).toBe("unnamed.md");
    const long = sanitizeFilename("x".repeat(300) + ".md");
    expect(Array.from(long).length).toBeLessThanOrEqual(120);
  });
});

describe("validateUploads: accepts the real corpus", () => {
  it("accepts all 10 original SOP files with no rejections", () => {
    const v = validateUploads(realFiles(), "production");
    expect(v.rejections).toEqual([]);
    expect(v.documents).toHaveLength(10);
  });
});

describe("validateUploads: every rejection returns a clear error and keeps nothing", () => {
  const code = (inputs: UploadInput[], env: "development" | "production" = "development") => validateUploads(inputs, env).rejections.map((r) => r.code);
  it("no files", () => expect(code([])).toEqual(["no_files"]));
  it("a non-.md file", () => expect(code([{ name: "notes.txt", bytes: enc(doc("5")) }])).toEqual(["not_markdown"]));
  it("an empty file", () => expect(code([{ name: "a.md", bytes: new Uint8Array() }])).toEqual(["empty"]));
  it("a file over 512 KB", () => {
    const big = enc(doc("5") + "x".repeat(UPLOAD_LIMITS.maxFileBytes));
    expect(code([{ name: "05-a.md", bytes: big }])).toEqual(["too_large"]);
  });
  it("a total over 4 MB (each file under 512 KB)", () => {
    const f = (i: number) => ({ name: `0${i}-a.md`, bytes: enc(doc(String(i)) + "y".repeat(500 * 1024)) });
    const v = validateUploads(Array.from({ length: 9 }, (_, i) => f(i + 1)), "development");
    expect(v.rejections.map((r) => r.code)).toEqual(["total_too_large"]);
    expect(v.documents).toEqual([]);
  });
  it("a NUL byte (binary content)", () => {
    const b = enc(doc("5")); const bad = new Uint8Array(b.length + 1); bad.set(b); bad[b.length] = 0;
    expect(code([{ name: "05-a.md", bytes: bad }])).toEqual(["nul_byte"]);
  });
  it("invalid UTF-8", () => expect(code([{ name: "05-a.md", bytes: new Uint8Array([0x23, 0x20, 0xff, 0xfe, 0x0a]) }])).toEqual(["not_utf8"]));
  it("a missing H1", () => expect(code([{ name: "05-a.md", bytes: enc("## 1. Rules\n\ntext\n") }])).toContain("missing_h1"));
  it("no '##' section", () => expect(code([{ name: "05-a.md", bytes: enc("# SOP 5: T\n\nonly a preamble\n") }])).toContain("no_sections"));
  it("more than 200 sections", () => {
    const many = "# SOP 5: T\n\n" + Array.from({ length: 201 }, (_, i) => `## ${i + 1}. S${i}\n\ntext ${i}\n`).join("\n");
    expect(code([{ name: "05-a.md", bytes: enc(many) }])).toContain("too_many_sections");
  });
  it("a reserved key is rejected in production but allowed in development and eval", () => {
    const f = [{ name: "98-x.md", bytes: enc(doc("98")) }];
    expect(code(f, "production")).toEqual(["reserved_key"]);
    expect(code(f, "development")).toEqual([]);
    expect(validateUploads(f, "eval").rejections).toEqual([]);
  });
  it("two files with the same document key reject both", () => {
    const v = validateUploads([{ name: "05-a.md", bytes: enc(doc("5")) }, { name: "05-b.md", bytes: enc(doc("5", "v2")) }], "development");
    expect(v.rejections.map((r) => r.code)).toEqual(["duplicate_key", "duplicate_key"]);
    expect(v.documents).toEqual([]);
  });
  it("an expected key that the text no longer matches (editor)", () => {
    const v = validateUploads([{ name: "05-a.md", bytes: enc(doc("6")) }], "development", { expectedKey: "SOP05" });
    expect(v.rejections.map((r) => r.code)).toEqual(["key_mismatch"]);
  });
  it("keeps the valid file out of the result when another file in the batch is rejected", () => {
    const v = validateUploads([{ name: "05-a.md", bytes: enc(doc("5")) }, { name: "x.txt", bytes: enc("hi") }], "development");
    expect(v.rejections.map((r) => r.code)).toEqual(["not_markdown"]);
    expect(v.documents).toHaveLength(1);        // preview can still show it; the caller commits nothing because can_commit is false
  });
  it("messages are specific and never echo file content", () => {
    const v = validateUploads([{ name: "05-a.md", bytes: enc("SECRET-BODY-TEXT") }], "development");
    expect(v.rejections.every((r) => r.message.length > 10 && !r.message.includes("SECRET-BODY-TEXT"))).toBe(true);
  });
});

describe("textToUploadBytes", () => {
  it("rejects lone surrogates and encodes well-formed text", () => {
    expect(textToUploadBytes("ok \u{1F600}").ok).toBe(true);
    expect(textToUploadBytes("bad \uD800 x").ok).toBe(false);
    expect(textToUploadBytes("bad \uDC00 x").ok).toBe(false);
  });
});

// ---- preview, commit and delete against a scripted fake database ----
function fakeDb(opts: { docs?: unknown[]; sections?: unknown[]; rpc?: (name: string, args: unknown) => unknown } = {}) {
  const rpc = vi.fn(async (name: string, args: unknown) => ({ data: opts.rpc ? opts.rpc(name, args) : { run_id: "run-1" }, error: null }));
  const writes: string[] = [];
  const from = vi.fn((table: string) => chain(() => ({ data: table === "sop_documents" ? opts.docs ?? [] : opts.sections ?? [], error: null })));
  return { admin: { from, rpc } as unknown as SupabaseClient, rpc, from, writes };
}
const storedFor = (files: UploadInput[]) => files.map((f, i) => {
  const d = parseSopMarkdown(new TextDecoder().decode(f.bytes), f.name);
  return { id: `doc-${i}`, doc_key: d.doc_key, version: 1, status: "active", content_hash: d.content_hash };
});

describe("buildPreview", () => {
  it("uploading the original 10 files reports zero changes (M3 exit criterion, against a scripted database)", async () => {
    const files = realFiles();
    const { admin, rpc } = fakeDb({ docs: storedFor(files) });
    const p = await buildPreview(admin, validateUploads(files, "production"), "production");
    expect(p.counts).toEqual({ added: 0, changed: 0, unchanged: 10 });
    expect(p.documents.every((d) => d.change === "unchanged" && d.section_diff === null)).toBe(true);
    expect(rpc).not.toHaveBeenCalled();          // a preview never writes
  });
  it("reports added documents with a token and can_commit", async () => {
    const { admin } = fakeDb();
    const p = await buildPreview(admin, validateUploads([{ name: "05-a.md", bytes: enc(doc("5")) }], "development"), "development");
    expect(p.counts).toEqual({ added: 1, changed: 0, unchanged: 0 });
    expect(p.can_commit).toBe(true);
    expect(p.token).toBe(previewToken(validateUploads([{ name: "05-a.md", bytes: enc(doc("5")) }], "development").documents));
  });
  it("reports a changed document with a section-level diff", async () => {
    const v1 = parseSopMarkdown(doc("5"), "05-a.md");
    const { admin } = fakeDb({
      docs: [{ id: "d1", doc_key: "SOP05", version: 1, status: "active", content_hash: v1.content_hash }],
      sections: v1.sections.map((s) => ({ document_id: "d1", section_key: s.section_key, content_hash: s.content_hash, embed_hash: s.embed_hash, embedding: [0] })),
    });
    const v2 = validateUploads([{ name: "05-a.md", bytes: enc(doc("5", "CHANGED") + "\n## 2. New\n\nnew text\n") }], "development");
    const p = await buildPreview(admin, v2, "development");
    expect(p.counts.changed).toBe(1);
    expect(p.documents[0].previous_version).toBe(1);
    expect(p.documents[0].section_diff).toEqual({ added: ["SOP05#2"], changed: ["SOP05#1"], removed: [] });
  });
  it("a re-add after deletion is reported as changed (new version), not unchanged", async () => {
    const d = parseSopMarkdown(doc("5"), "05-a.md");
    const { admin } = fakeDb({ docs: [{ id: "d1", doc_key: "SOP05", version: 2, status: "deleted", content_hash: d.content_hash }] });
    const p = await buildPreview(admin, validateUploads([{ name: "05-a.md", bytes: enc(doc("5")) }], "development"), "development");
    expect(p.counts).toEqual({ added: 0, changed: 1, unchanged: 0 });
  });
  it("with rejections, can_commit is false and no token is issued when nothing parsed", async () => {
    const { admin, from } = fakeDb();
    const p = await buildPreview(admin, validateUploads([{ name: "x.txt", bytes: enc("hi") }], "development"), "development");
    expect(p).toMatchObject({ can_commit: false, token: null, documents: [] });
    expect(from).not.toHaveBeenCalled();         // rejected input never reaches the database
  });
  it("adds a warning for an un-numbered '###' heading", async () => {
    const md = "# SOP 5: T\n\n## 1. A\n\n### Loose heading\n\ntext\n";
    const p = await buildPreview(fakeDb().admin, validateUploads([{ name: "05-a.md", bytes: enc(md) }], "development"), "development");
    expect(p.documents[0].warnings.join("\n")).toMatch(/'###' heading without numbering/);
  });
});

describe("commitUploads", () => {
  const files = [{ name: "05-a.md", bytes: enc(doc("5")) }];
  const embedderSpy = () => { const e = fakeEmbedder(); const embed = vi.spyOn(e, "embed"); return { e, embed }; };
  it("applies through apply_ingestion with the admin id and source, embedding only new sections", async () => {
    const { admin, rpc } = fakeDb();
    const v = validateUploads(files, "development");
    const { e, embed } = embedderSpy();
    const r = await commitUploads(admin, v, { env: "development", embedder: e, adminId: "admin-1", source: "upload", token: previewToken(v.documents) });
    expect(r).toMatchObject({ run_id: "run-1", added: ["SOP05"], embedded: 2 });   // the preamble (#0) and section 1
    expect(embed).toHaveBeenCalledTimes(1);
    const payload = (rpc.mock.calls[0][1] as { payload: { admin_id: string; source: string; documents: unknown[] } }).payload;
    expect(payload).toMatchObject({ admin_id: "admin-1", source: "upload" });
    expect(payload.documents).toHaveLength(1);
  });
  it("refuses, with no database call and no embedding, when anything was rejected", async () => {
    const { admin, rpc, from } = fakeDb();
    const v = validateUploads([...files, { name: "x.txt", bytes: enc("hi") }], "development");
    const { e, embed } = embedderSpy();
    await expect(commitUploads(admin, v, { env: "development", embedder: e, adminId: "a", source: "upload", token: "t" })).rejects.toBeInstanceOf(IngestRejected);
    expect(rpc).not.toHaveBeenCalled(); expect(from).not.toHaveBeenCalled(); expect(embed).not.toHaveBeenCalled();
  });
  it("refuses a token that does not match the content", async () => {
    const { admin, rpc } = fakeDb();
    const { e, embed } = embedderSpy();
    await expect(commitUploads(admin, validateUploads(files, "development"), { env: "development", embedder: e, adminId: "a", source: "upload", token: "stale" }))
      .rejects.toBeInstanceOf(PreviewMismatch);
    expect(rpc).not.toHaveBeenCalled(); expect(embed).not.toHaveBeenCalled();
  });
  it("refuses fake embeddings in production (the production guard is intact)", async () => {
    const { admin, rpc } = fakeDb();
    const v = validateUploads(files, "production");
    await expect(commitUploads(admin, v, { env: "production", embedder: fakeEmbedder(), adminId: "a", source: "upload", token: previewToken(v.documents) })).rejects.toThrow(/fake embeddings/);
    expect(rpc).not.toHaveBeenCalled();
  });
  it("an unchanged batch writes nothing", async () => {
    const d = parseSopMarkdown(doc("5"), "05-a.md");
    const { admin, rpc } = fakeDb({ docs: [{ id: "d1", doc_key: "SOP05", version: 1, status: "active", content_hash: d.content_hash }] });
    const v = validateUploads(files, "development");
    const r = await commitUploads(admin, v, { env: "development", embedder: fakeEmbedder(), adminId: "a", source: "upload", token: previewToken(v.documents) });
    expect(r).toMatchObject({ run_id: null, unchanged: ["SOP05"], added: [], changed: [] });
    expect(rpc).not.toHaveBeenCalled();
  });
});

describe("softDeleteDocument", () => {
  it("soft-deletes an active document through apply_ingestion with source delete", async () => {
    const { admin, rpc } = fakeDb({ docs: [{ status: "active" }], rpc: () => ({ run_id: "r9", removed: 1 }) });
    expect(await softDeleteDocument(admin, "SOP05", "admin-1")).toEqual({ run_id: "r9" });
    expect(rpc.mock.calls[0][1]).toMatchObject({ payload: { source: "delete", deletes: ["SOP05"], admin_id: "admin-1" } });
  });
  it("refuses an unknown or already inactive document without calling the database function", async () => {
    const none = fakeDb({ docs: [] });
    await expect(softDeleteDocument(none.admin, "SOP05", "a")).rejects.toBeInstanceOf(DocumentNotFound);
    const gone = fakeDb({ docs: [{ status: "deleted" }] });
    await expect(softDeleteDocument(gone.admin, "SOP05", "a")).rejects.toBeInstanceOf(DocumentNotActive);
    expect(none.rpc).not.toHaveBeenCalled(); expect(gone.rpc).not.toHaveBeenCalled();
  });
});
