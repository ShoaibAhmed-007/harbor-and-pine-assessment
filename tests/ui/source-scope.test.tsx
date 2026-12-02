import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import AnswerCard from "@/components/AnswerCard";
import { SourcesProvider } from "@/components/SourcesContext";
import type { SourceInfo, UiMessage } from "@/lib/shared/types";
import { doorMessage, sourceFor } from "./helpers";

// Source cards for a property-scoped answer: the property the ANSWER was generated under selects the view, never the current selection.
beforeEach(() => { window.localStorage.clear(); });
const scoped = (property: string | undefined): UiMessage => { const m = doorMessage(); return { ...m, answer: { ...m.answer!, ...(property ? { property_scope: property } : {}) } }; };
const withScope = (scope: SourceInfo["scope"], over: Partial<SourceInfo> = {}) => ({ ...sourceFor("SOP01#3"), ...(scope ? { scope } : {}), ...over });
const renderCard = (msg: UiMessage, info: SourceInfo) => {
  const fetcher = vi.fn(async (ids: string[]) => [info].filter((i) => ids.includes(i.id)));
  render(<SourcesProvider fetcher={fetcher}><AnswerCard message={msg} answer={msg.answer!} /></SourcesProvider>);
  return fetcher;
};

describe("scoped source cards", () => {
  it("requests the sources with the property stored on the answer, not the property currently selected", async () => {
    window.localStorage.setItem("hp.property", "oak-street-cottage");            // the user has since switched to Oak Street
    const f = renderCard(scoped("harbor-loft"), withScope({ property: "harbor-loft", expansion: "full", hidden_rows: 0 }));
    await screen.findByRole("region", { name: /SOP 01: Guest Check-In/ });
    expect(f).toHaveBeenCalledWith(expect.any(Array), "harbor-loft");
  });
  it("an answer with no stored property (All properties, or stored before scoping existed) is requested exactly as before", async () => {
    window.localStorage.setItem("hp.property", "oak-street-cottage");
    const f = renderCard(scoped(undefined), sourceFor("SOP01#3"));
    await screen.findByRole("region", { name: /SOP 01: Guest Check-In/ });
    expect(f.mock.calls.every((c) => c.length === 1)).toBe(true);
    expect(await screen.findByRole("button", { name: "View full section" })).toBeInTheDocument();
  });
  it("a section that cannot be filtered keeps its verified quote, removes the full-section expansion and says why", async () => {
    renderCard(scoped("harbor-loft"), withScope({ property: "harbor-loft", expansion: "disabled", hidden_rows: 0 }, { content_md: "" }));
    const card = await screen.findByRole("region", { name: /SOP 01: Guest Check-In/ });
    expect(within(card).getByText("Never send door codes earlier than 12:00 PM on the arrival day")).toBeInTheDocument();   // the exact verified fragment
    expect(within(card).queryByRole("button", { name: "View full section" })).toBeNull();
    expect(within(card).getByTestId("source-scope-notice")).toHaveTextContent(/information for other properties/);
    expect(within(card).getByTestId("source-scope-notice")).not.toHaveTextContent(/exactly what the SOP says/);
  });
  it("a filtered section shows the unchanged remaining text and how many lines are not shown", async () => {
    const user = userEvent.setup();
    renderCard(scoped("oak-street-cottage"), withScope({ property: "oak-street-cottage", expansion: "filtered", hidden_rows: 4 }));
    const card = await screen.findByRole("region", { name: /SOP 01: Guest Check-In/ });
    await user.click(within(card).getByRole("button", { name: "View full section" }));
    expect(within(card).getByTestId("source-scope-notice")).toHaveTextContent("4 lines for other properties are not shown. The text below is unchanged.");
  });
  it("an unscoped section shows no scope notice", async () => {
    const user = userEvent.setup();
    renderCard(scoped(undefined), sourceFor("SOP01#3"));
    const card = await screen.findByRole("region", { name: /SOP 01: Guest Check-In/ });
    await user.click(within(card).getByRole("button", { name: "View full section" }));
    expect(within(card).queryByTestId("source-scope-notice")).toBeNull();
  });
});
