import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import AnswerCard from "@/components/AnswerCard";
import { SourcesProvider } from "@/components/SourcesContext";
import { getSources } from "@/lib/chat/sources";
import { clearNameMaskCache } from "@/lib/rag/masks";
import type { SourceInfo, UiMessage } from "@/lib/shared/types";
import { ask, claim, emptyOutput } from "../unit/rag-fixtures";
import { idOf, makeCorpusClient } from "../unit/corpus-client";
import { assistantMessage, sourceFor } from "./helpers";

// M1: template (and source) requests use the property stored with the ANSWER, never the current selector; a template written for another property is not shown.
beforeEach(() => { window.localStorage.clear(); clearNameMaskCache(); });
const out = (o: Partial<ReturnType<typeof emptyOutput>>) => ({ ...emptyOutput(), ...o });
const templateMsg = (id: string, property?: string): UiMessage => {
  const m = assistantMessage(out({ asks: [ask("a1", "deposit hold fails")], claims: [claim({ id: "c1", kind: "template", template_id: "D1", handle: "S1", text: "x",
    quote_fragments: ["> Hi {first name}, we tried to place the refundable ${amount} security deposit hold for your stay"] })] }), "What should I send when the deposit hold fails?", ["SOP05#3"], id);
  return property ? { ...m, answer: { ...m.answer!, property_scope: property } } : m;
};
const providerWith = (fetcher: (ids: string[], property?: string) => Promise<SourceInfo[]>, ...msgs: UiMessage[]) =>
  render(<SourcesProvider fetcher={fetcher}>{msgs.map((m) => <AnswerCard key={m.id} message={m} answer={m.answer!} />)}</SourcesProvider>);

describe("template cards use the answer's stored property", () => {
  it("requests the section with the stored property even after the selector changed, and shows the template", async () => {
    window.localStorage.setItem("hp.property", "oak-street-cottage");
    const info = { ...sourceFor("SOP05#3"), scope: { property: "harbor-loft", expansion: "full" as const, hidden_rows: 0 } };
    const fetcher = vi.fn<(ids: string[], property?: string) => Promise<SourceInfo[]>>(async (ids) => [info].filter((i) => ids.includes(i.id)));
    providerWith(fetcher, templateMsg("m1", "harbor-loft"));
    expect(await screen.findByRole("group", { name: "Template D1" })).toHaveTextContent("security deposit hold");
    expect(fetcher.mock.calls.length).toBeGreaterThan(0);
    for (const call of fetcher.mock.calls) expect(call[1]).toBe("harbor-loft");                   // never unscoped, never the current selection
  });
  it("a template the property view dropped (written for another property) is not shown, and the card says to review the source", async () => {
    const info = { ...sourceFor("SOP05#3"), templates: [], scope: { property: "harbor-loft", expansion: "full" as const, hidden_rows: 0 } };
    providerWith(async (ids) => [info].filter((i) => ids.includes(i.id)), templateMsg("m1", "harbor-loft"));
    expect(await screen.findByTestId("template-scope-notice")).toHaveTextContent("is not shown for this property");
    expect(within(screen.getByRole("group", { name: "Template D1" })).queryByText(/security deposit hold/)).toBeNull();   // (the verified quote in the source card is a different element)
  });
  it("a legacy answer (no stored property) is requested unscoped exactly as before, and no scope is invented", async () => {
    window.localStorage.setItem("hp.property", "oak-street-cottage");
    const fetcher = vi.fn<(ids: string[], property?: string) => Promise<SourceInfo[]>>(async (ids) => [sourceFor("SOP05#3")].filter((i) => ids.includes(i.id)));
    providerWith(fetcher, templateMsg("m1"));
    expect(await screen.findByRole("group", { name: "Template D1" })).toHaveTextContent("security deposit hold");
    for (const call of fetcher.mock.calls) expect(call.length).toBe(1);
  });
  it("cache keys include the scope: the same section for a scoped and a legacy answer is fetched once for each", async () => {
    const fetcher = vi.fn<(ids: string[], property?: string) => Promise<SourceInfo[]>>(async (ids) => [sourceFor("SOP05#3")].filter((i) => ids.includes(i.id)));
    providerWith(fetcher, templateMsg("m1", "harbor-loft"), templateMsg("m2"));
    await screen.findAllByRole("group", { name: "Template D1" });
    const scopes = fetcher.mock.calls.map((c) => c[1] ?? "none");
    expect(new Set(scopes)).toEqual(new Set(["harbor-loft", "none"]));
    expect(scopes.filter((s) => s === "harbor-loft")).toHaveLength(1); expect(scopes.filter((s) => s === "none")).toHaveLength(1);
  });
});

describe("the server drops a template written for another property", () => {
  it("SOP 03 section 3.3 carries the Bellview parking-registration template: offered for Bellview, not for the Harbor Loft; global templates stay", async () => {
    const c = makeCorpusClient().client;
    const bt = (await getSources(c, [idOf("SOP03#3.3")], "bellview-tower-1207"))[0];
    const hl = (await getSources(c, [idOf("SOP03#3.3")], "harbor-loft"))[0];
    expect(bt.templates.map((t) => t.id)).toEqual(["P2"]);
    expect(hl.templates).toEqual([]);
    expect((await getSources(c, [idOf("SOP03#3.3")]))[0].templates.map((t) => t.id)).toEqual(["P2"]);               // legacy / All: unchanged
    expect((await getSources(c, [idOf("SOP05#3")], "harbor-loft"))[0].templates.map((t) => t.id)).toEqual(["D1"]);   // a global template stays
  });
});
