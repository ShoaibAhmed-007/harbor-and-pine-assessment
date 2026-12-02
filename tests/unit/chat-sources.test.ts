import { describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { getSources, MAX_SOURCE_IDS } from "@/lib/chat/sources";
import { chain } from "./chat-fixtures";
import { section } from "./rag-fixtures";

const row = (key: string, over: Record<string, unknown> = {}) => { const { doc, s } = section(key); return { id: `id-${key}`, section_key: key, part: 1, heading_path: s.heading_path, content_md: s.content_md,
  template_ids: s.template_ids, is_active: true, sop_documents: { doc_key: doc.doc_key, title: doc.title, owner: doc.owner, last_reviewed: doc.last_reviewed, version: 1, status: "active" }, ...over }; };
const client = (...results: { data: unknown; error?: unknown }[]) => {
  let i = 0;
  const from = vi.fn(() => chain(() => ({ data: results[i]?.data ?? null, error: results[i++]?.error ?? null })));
  return { from, c: { from } as unknown as SupabaseClient };
};

describe("getSources (read-only, user-scoped)", () => {
  it("returns document metadata, heading path, full text and source-extracted templates, in the requested order", async () => {
    const { c } = client({ data: [row("SOP05#3"), row("SOP01#3")] });
    const out = await getSources(c, ["id-SOP01#3", "id-SOP05#3"]);
    expect(out.map((s) => s.section_key)).toEqual(["SOP01#3", "SOP05#3"]);
    expect(out[0].doc).toMatchObject({ doc_key: "SOP01", owner: section("SOP01#3").doc.owner, last_reviewed: section("SOP01#3").doc.last_reviewed });
    expect(out[1].templates).toEqual([expect.objectContaining({ id: "D1", title: "D1 – Deposit hold failed" })]);
    expect(out[1].templates[0].text).toContain("Could you update your card here: {payment link}?");
    expect(out[0].content_md).toBe(section("SOP01#3").s.content_md);
    expect(out.every((s) => s.currency.state === "current")).toBe(true);
  });
  it("omits ids the database did not return (RLS-hidden or unknown) instead of inventing them", async () => {
    const { c } = client({ data: [row("SOP01#3")] });
    expect((await getSources(c, ["id-SOP01#3", "00000000-0000-4000-8000-000000000000"])).map((s) => s.id)).toEqual(["id-SOP01#3"]);
  });
  it("marks a superseded section 'updated' with the current section id, and 'removed' when no active section carries the key", async () => {
    const { c, from } = client({ data: [row("SOP01#3", { is_active: false }), row("SOP05#3", { is_active: false })] }, { data: [{ id: "new-sop01", section_key: "SOP01#3", part: 1 }] });
    const out = await getSources(c, ["id-SOP01#3", "id-SOP05#3"]);
    expect(out[0].currency).toEqual({ state: "updated", current_section_id: "new-sop01" });
    expect(out[1].currency).toEqual({ state: "removed", current_section_id: null });
    expect(from).toHaveBeenCalledTimes(2);                                 // one lookup for the stale keys, not one per section
  });
  it("makes no second query when nothing is superseded, and none for an empty list; caps and dedupes ids", async () => {
    const a = client({ data: [row("SOP01#3")] });
    await getSources(a.c, ["id-SOP01#3", "id-SOP01#3"]);
    expect(a.from).toHaveBeenCalledTimes(1);
    const b = client();
    expect(await getSources(b.c, [])).toEqual([]);
    expect(b.from).not.toHaveBeenCalled();
    const many = client({ data: [] });
    await getSources(many.c, Array.from({ length: 80 }, (_, i) => `id-${i}`));
    expect(MAX_SOURCE_IDS).toBe(50);
  });
  it("throws a generic error when the database fails", async () => {
    await expect(getSources(client({ data: null, error: { message: "SECRET-DETAIL" } }).c, ["x"])).rejects.toThrow("reading sources failed");
  });
});
