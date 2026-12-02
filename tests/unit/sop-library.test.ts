import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";
import { getLibraryDocument, listLibrary } from "@/lib/sops/library";
import { clearNameMaskCache, getCorpusScope } from "@/lib/rag/masks";
import { mentionsOtherProperty } from "@/lib/rag/sourcescope";
import { normalizeText } from "@/lib/rag/normalize";
import { PROPERTIES, propertyById } from "@/lib/shared/properties";
import { askAboutDocument, askAboutSection, chatHref, sanitizeAsk } from "@/lib/shared/library";
import { allSections, docs } from "./rag-fixtures";
import { makeCorpusClient } from "./corpus-client";

// SOP Library, against the REAL parsed corpus (the in-memory client serves the same rows the database holds).
vi.mock("server-only", () => ({}));
const requireUser = vi.fn();
vi.mock("@/lib/auth", () => ({ requireUser: () => requireUser() }));
beforeEach(() => { clearNameMaskCache(); requireUser.mockReset(); });
const client = () => makeCorpusClient().client;
const stored = (key: string) => allSections.find(({ s }) => s.section_key === key)!.s;
const SCOPED = PROPERTIES.filter((p) => p.id !== "all");

describe("listing and search", () => {
  it("lists every active SOP with its stored metadata, and nothing invented", async () => {
    const out = await listLibrary(client());
    expect(out.documents.map((d) => d.doc_key)).toEqual(docs.map((d) => d.doc_key));
    for (const d of out.documents) {
      const src = docs.find((x) => x.doc_key === d.doc_key)!;
      expect(d).toMatchObject({ title: src.title, owner: src.owner, last_reviewed: src.last_reviewed, version: 1 });
      expect(d.section_count).toBe(src.sections.filter((s) => !s.section_key.endsWith("#0")).length);
    }
    expect(out).toMatchObject({ property: "all", query: null, hidden_sections: 0, hits: [] });
  });
  it("searches titles, headings and section text case-insensitively, with the stored text in the excerpt", async () => {
    const out = await listLibrary(client(), { q: "DEPOSIT" });
    expect(out.query).toBe("deposit");
    expect(out.documents.some((d) => d.doc_key === "SOP05" && d.matches! > 3)).toBe(true);
    expect(out.hits.some((h) => h.hit_in === "title" && h.doc_key === "SOP05")).toBe(true);
    expect(out.hits.some((h) => h.hit_in === "heading" && /deposit/i.test(h.heading ?? ""))).toBe(true);
    const content = out.hits.find((h) => h.hit_in === "content")!;
    expect(content.snippet.toLowerCase()).toContain("deposit");
    expect(allSections.some(({ s }) => s.content_md.replace(/\*+/g, "").replace(/\s+/g, " ").includes(content.snippet.replace(/…/g, "").trim()))).toBe(true);   // an excerpt, not a rewrite
    expect((await listLibrary(client(), { q: "zzzqqxx" })).documents).toEqual([]);
  });
  it("an empty or whitespace query is a plain listing", async () => {
    expect((await listLibrary(client(), { q: "   " })).documents).toHaveLength(10);
  });
});

describe("original text and tables", () => {
  it("returns each section's stored text unchanged and in document order (All properties)", async () => {
    const d = (await getLibraryDocument(client(), "SOP05", "all"))!;
    const src = docs.find((x) => x.doc_key === "SOP05")!.sections.filter((s) => !s.section_key.endsWith("#0"));
    expect(d.sections.map((s) => s.section_key)).toEqual(src.map((s) => s.section_key));
    for (const s of d.sections) expect(s.content_md).toBe(src.find((x) => x.section_key === s.section_key && x.part === s.part)!.content_md);
    expect(d.sections.find((s) => s.section_key === "SOP05#2")!.content_md).toContain("| Booking type | Deposit |");   // the table is preserved
    expect(d.sections.every((s) => s.mode === "full" && s.hidden_rows === 0)).toBe(true);
  });
  it("an unknown SOP is not found", async () => { expect(await getLibraryDocument(client(), "SOP99", "all")).toBeNull(); });
});

describe("property views: specific, shared, mixed", () => {
  it("hides sections exclusive to other properties, labels the rest, and counts what is hidden", async () => {
    const oak = (await getLibraryDocument(client(), "SOP03", "oak-street-cottage"))!;
    const keys = oak.sections.map((s) => s.section_key);
    expect(keys).toContain("SOP03#3.2");
    for (const k of ["SOP03#3.1", "SOP03#3.3", "SOP03#3.4"]) expect(keys).not.toContain(k);
    expect(oak.hidden_sections).toBe(3);
    expect(oak.sections.find((s) => s.section_key === "SOP03#3.2")).toMatchObject({ badge: "property_specific", badge_properties: ["oak-street-cottage"], mode: "full" });
    expect(oak.sections.find((s) => s.section_key === "SOP03#2")).toMatchObject({ badge: "all_properties" });
    expect(oak.sections.find((s) => s.section_key === "SOP03#1")).toMatchObject({ badge: "shared" });
    const riverside = (await getLibraryDocument(client(), "SOP03", "riverside-duplex-b"))!;
    expect(riverside.sections.find((s) => s.section_key === "SOP03#3.4")).toMatchObject({ badge: "multi_property", badge_properties: ["riverside-duplex-a", "riverside-duplex-b"] });
  });
  it("a mixed section is filtered line by line for a property, and shown whole for All properties", async () => {
    const all = (await getLibraryDocument(client(), "SOP08", "all"))!.sections.find((s) => s.section_key === "SOP08#2")!;
    expect(all).toMatchObject({ badge: "mixed", mode: "full" });
    expect(all.content_md).toContain("Riverside Duplex B");
    const oak = (await getLibraryDocument(client(), "SOP08", "oak-street-cottage"))!.sections.find((s) => s.section_key === "SOP08#2")!;
    expect(oak).toMatchObject({ badge: "mixed", mode: "filtered", hidden_rows: 4 });
    expect(oak.content_md).toContain("Oak Street Cottage");
    for (const other of ["The Harbor Loft", "Bellview Tower 1207", "Riverside Duplex A", "Riverside Duplex B"]) expect(oak.content_md).not.toContain(other);
    const kept = oak.content_md!.split("\n"), original = stored("SOP08#2").content_md.split("\n");
    expect(kept.every((l) => original.includes(l))).toBe(true);                       // lines are removed, never rewritten
  });
  it("content that cannot be separated is not shown (and not searchable) for a scoped property, but is for the property it names", async () => {
    const harbor = (await getLibraryDocument(client(), "SOP10", "harbor-loft"))!.sections.find((s) => s.section_key === "SOP10#5")!;
    expect(harbor).toMatchObject({ mode: "disabled", content_md: null });
    expect((await getLibraryDocument(client(), "SOP10", "bellview-tower-1207"))!.sections.find((s) => s.section_key === "SOP10#5")).toMatchObject({ mode: "full" });
    const hit = (p: string) => listLibrary(client(), { q: "laundry closet", property: p }).then((r) => r.hits.length);
    expect(await hit("harbor-loft")).toBe(0);
    expect(await hit("bellview-tower-1207")).toBeGreaterThan(0);
    expect(await hit("all")).toBeGreaterThan(0);
  });
  it("never exposes another property's rows or clauses to a scoped user: no shown line mentions another property", async () => {
    const { propertyScope } = await getCorpusScope(client());
    for (const p of SCOPED) {
      const name = normalizeText(propertyById(p.id)!.name);
      const list = await listLibrary(client(), { property: p.id });
      for (const doc of list.documents) {
        const d = (await getLibraryDocument(client(), doc.doc_key, p.id))!;
        for (const s of d.sections) {
          if (s.mode === "disabled") { expect(s.content_md).toBeNull(); continue; }
          for (const line of (s.content_md ?? "").split("\n")) if (!/^\s*#/.test(line)) expect(mentionsOtherProperty(line, name, propertyScope), `${p.id} ${s.section_key}: ${line}`).toBe(false);
        }
      }
    }
  });
});

describe("Ask about this SOP", () => {
  it("builds the question from the stored title and heading only, and the chat page reads it back safely", () => {
    const title = docs.find((d) => d.doc_key === "SOP05")!.title;
    expect(askAboutDocument(title)).toBe(`What are the key rules in ${title}?`);
    expect(askAboutSection(title, "5.1 What can be deducted")).toContain("5.1 What can be deducted");
    expect(chatHref("What? & more")).toBe("/?ask=What%3F%20%26%20more");
    expect(sanitizeAsk(" a\u0000b\n")).toBe("a b");
    expect(sanitizeAsk(["x", "y"])).toBe("x");
    expect(sanitizeAsk(undefined)).toBe("");
    expect(sanitizeAsk("x".repeat(900))).toHaveLength(500);
  });
});

describe("authentication and authorization (routes)", () => {
  const unauthorized = () => ({ error: NextResponse.json({ error: "unauthorized" }, { status: 401 }) });
  const authed = () => requireUser.mockResolvedValue({ user: { id: "u" }, supabase: client() });
  const ctx = (docKey: string) => ({ params: Promise.resolve({ docKey }) }) as never;
  it("401 without a session on both routes, with no content", async () => {
    requireUser.mockImplementation(async () => unauthorized());
    const list = await (await import("@/app/api/sops/route")).GET(new NextRequest("http://localhost/api/sops"));
    const one = await (await import("@/app/api/sops/[docKey]/route")).GET(new NextRequest("http://localhost/api/sops/SOP05"), ctx("SOP05"));
    for (const r of [list, one]) { expect(r.status).toBe(401); expect(await r.json()).toEqual({ error: "unauthorized" }); }
  });
  it("a signed-in user gets the list and a document; invalid input is a 400 and an unknown SOP a 404", async () => {
    authed();
    const { GET } = await import("@/app/api/sops/route"); const doc = await import("@/app/api/sops/[docKey]/route");
    const ok = await GET(new NextRequest("http://localhost/api/sops?q=deposit&property=oak-street-cottage"));
    expect(ok.status).toBe(200); expect(ok.headers.get("Cache-Control")).toBe("no-store");
    expect(((await ok.json()) as { property: string }).property).toBe("oak-street-cottage");
    expect((await GET(new NextRequest("http://localhost/api/sops?property=nowhere"))).status).toBe(400);
    expect((await GET(new NextRequest(`http://localhost/api/sops?q=${"x".repeat(101)}`))).status).toBe(400);
    expect((await doc.GET(new NextRequest("http://localhost/api/sops/SOP05"), ctx("SOP05"))).status).toBe(200);
    expect((await doc.GET(new NextRequest("http://localhost/api/sops/SOP99"), ctx("SOP99"))).status).toBe(404);
    expect((await doc.GET(new NextRequest("http://localhost/api/sops/..%2Fetc"), ctx("../etc"))).status).toBe(400);
    expect((await doc.GET(new NextRequest("http://localhost/api/sops/SOP05?property=x"), ctx("SOP05"))).status).toBe(400);
  });
  it("is read-only: the routes export GET and nothing that writes", async () => {
    for (const m of [await import("@/app/api/sops/route"), await import("@/app/api/sops/[docKey]/route")]) {
      for (const verb of ["POST", "PUT", "PATCH", "DELETE"]) expect(m).not.toHaveProperty(verb);
    }
  });
  it("a database error is a fixed 500 message, never details", async () => {
    requireUser.mockResolvedValue({ user: { id: "u" }, supabase: { from: () => { throw new Error("SECRET-DB-DETAIL"); } } });
    const r = await (await import("@/app/api/sops/route")).GET(new NextRequest("http://localhost/api/sops"));
    expect(r.status).toBe(500); expect(JSON.stringify(await r.json())).not.toContain("SECRET");
  });
});

describe("pages require a session", () => {
  it("the library pages redirect an anonymous visitor to login", async () => {
    vi.resetModules();
    vi.doMock("next/navigation", () => ({ redirect: (to: string) => { throw new Error(`REDIRECT:${to}`); }, notFound: () => { throw new Error("NOTFOUND"); } }));
    vi.doMock("@/lib/supabase/server", () => ({ createClient: async () => ({ auth: { getClaims: async () => ({ data: null }) } }) }));
    const index = (await import("@/app/library/page")).default; const one = (await import("@/app/library/[docKey]/page")).default;
    await expect(index()).rejects.toThrow("REDIRECT:/login?next=%2Flibrary");
    await expect(one({ params: Promise.resolve({ docKey: "SOP05" }) })).rejects.toThrow(/REDIRECT:\/login/);
    await expect(one({ params: Promise.resolve({ docKey: "../x" }) })).rejects.toThrow("NOTFOUND");
    vi.doUnmock("next/navigation"); vi.doUnmock("@/lib/supabase/server");
  });
});
