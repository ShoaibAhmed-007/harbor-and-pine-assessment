import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import AnswerCard from "@/components/AnswerCard";
import { SourcesProvider } from "@/components/SourcesContext";
import type { UiMessage } from "@/lib/shared/types";
import { ask, claim, emptyOutput, section } from "../unit/rag-fixtures";
import { assistantMessage, sourceFor } from "./helpers";

// M6 in the interface: a draft is decided from the sources loaded for the answer's stored property.
const lines = section("SOP08#2").s.content_md.split("\n");
const header = lines.find((l) => l.startsWith("|"))!;
const row = (name: string) => lines.find((l) => l.startsWith("|") && l.replace(/[*|]/g, "").trim().startsWith(name))!;
const petMsg = (property?: string): UiMessage => {
  const m = assistantMessage({ ...emptyOutput(), asks: [ask("a1", "which properties allow pets")], claims: [
    claim({ id: "c1", ask_id: "a1", handle: "S1", text: "Oak Street Cottage: Yes – dogs only. Max 2 dogs, each under 60 lb", quote_fragments: [header, row("Oak Street Cottage")] }),
    claim({ id: "c2", ask_id: "a1", handle: "S1", text: "Riverside Duplex A: Yes – dogs only. Max 1 dog, any size", quote_fragments: [header, row("Riverside Duplex A")] })] }, "Which properties allow pets?", ["SOP08#2"]);
  return property ? { ...m, answer: { ...m.answer!, property_scope: property } } : m;
};
const view = (m: UiMessage, info = sourceFor("SOP08#2")) =>
  render(<SourcesProvider fetcher={async (ids) => [info].filter((i) => ids.includes(i.id))}><AnswerCard message={m} answer={m.answer!} /></SourcesProvider>);

describe("guest reply draft safety", () => {
  it("All properties: per-property rows are not drafted; the card says staff must review the source", async () => {
    view(petMsg());
    expect(await screen.findByTestId("guest-reply-review")).toHaveTextContent("Staff must review the source cards before replying");
    expect(screen.queryByRole("button", { name: /Draft a guest reply/ })).toBeNull();
    expect(screen.getByTestId("status-banner")).toHaveTextContent("Answered");                      // the answer itself is unchanged
  });
  it("scoped to Oak Street Cottage: its own row is drafted verbatim, the Riverside row is left out with a note", async () => {
    view(petMsg("oak-street-cottage"), { ...sourceFor("SOP08#2"), scope: { property: "oak-street-cottage", expansion: "filtered", hidden_rows: 4 } });
    const btn = await screen.findByRole("button", { name: /Draft a guest reply/ });
    btn.click();
    const box = (await screen.findByLabelText("Guest reply draft", { selector: "textarea" })) as HTMLTextAreaElement;
    expect(box.value).toContain("Oak Street Cottage: Yes – dogs only.");
    expect(box.value).not.toContain("Riverside Duplex A");
    expect(await screen.findByRole("note", { name: "Before you send" })).toHaveTextContent("Staff must review the source before sending.");
  });
});
