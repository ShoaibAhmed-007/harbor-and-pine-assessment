import { describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import AnswerCard from "@/components/AnswerCard";
import { SourcesProvider } from "@/components/SourcesContext";
import type { SourceInfo, UiMessage } from "@/lib/shared/types";
import { ask, claim, emptyOutput } from "../unit/rag-fixtures";
import { assistantMessage, doorMessage, sourceFor } from "./helpers";

const renderCard = (msg: UiMessage, infos: SourceInfo[] = [sourceFor("SOP05#3"), sourceFor("SOP07#3"), sourceFor("SOP01#3")]) =>
  render(<SourcesProvider fetcher={async (ids) => infos.filter((i) => ids.includes(i.id))}><AnswerCard message={msg} answer={msg.answer!} /></SourcesProvider>);
const out = (o: Partial<ReturnType<typeof emptyOutput>>) => ({ ...emptyOutput(), ...o });
const sides = [{ handle: "S1", quote_fragments: ["the Guest Experience Lead decides whether to cancel the booking"] }, { handle: "S2", quote_fragments: ["only the Operations Manager can cancel"] }];
const Q = "Who is allowed to cancel a guest's booking?";
const GEL = claim({ id: "c1", ask_id: "a1", handle: "S1", kind: "authority", actor: "Guest Experience Lead", text: "The Guest Experience Lead decides whether to cancel the booking.", quote_fragments: ["the Guest Experience Lead decides whether to cancel the booking"] });

describe("Needs sign-off indicator", () => {
  it("approval: names the verified role, sits above the claims, and the existing claim tag, citations and sources remain", async () => {
    renderCard(assistantMessage(out({ asks: [ask("a1", "cancel the booking")], claims: [GEL] }), Q, ["SOP05#3"]));
    const note = screen.getByRole("region", { name: "Needs sign-off" });
    expect(within(note).getByText("Approval", { selector: "span" })).toBeInTheDocument();
    expect(note).toHaveTextContent("Approval required. The SOP gives Guest Experience Lead the authority here.");
    expect(screen.getByTestId("status-banner").compareDocumentPosition(note) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(note.compareDocumentPosition(screen.getByText(/decides whether to cancel the booking\./)) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByText("Approval: Guest Experience Lead")).toBeInTheDocument();
    expect(await screen.findByRole("region", { name: /SOP 05: Damage Deposits/ })).toBeInTheDocument();
  });
  it("conflict: shows the clarification item above the unchanged conflict block", () => {
    renderCard(assistantMessage(out({ asks: [ask("a1", "allowed to cancel a guest's booking")], relationships: [{ ask_id: "a1", type: "contradiction", sources: sides }] }), Q, ["SOP05#3", "SOP07#3"]));
    const note = screen.getByRole("region", { name: "Needs sign-off" });
    expect(note).toHaveTextContent("Conflicting SOPs. The SOPs give different instructions");
    expect(within(note).getByText("Conflict", { selector: "span" })).toBeInTheDocument();
    const block = screen.getByRole("group", { name: "Conflict between SOPs" });
    expect(note.compareDocumentPosition(block) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(block).toHaveTextContent("only the Operations Manager can cancel");
  });
  it("escalation: an ambiguity says it is unclear which SOP applies and to escalate to the owners", () => {
    renderCard(assistantMessage(out({ asks: [ask("a1", "allowed to cancel a guest's booking")], relationships: [{ ask_id: "a1", type: "ambiguity", sources: sides }] }), Q, ["SOP05#3", "SOP07#3"]));
    const note = screen.getByRole("region", { name: "Needs sign-off" });
    expect(within(note).getByText("Escalate", { selector: "span" })).toBeInTheDocument();
    expect(note).toHaveTextContent("Escalation required. It is unclear which SOP applies");
    expect(screen.getByRole("group", { name: "Ambiguous between SOPs" })).toBeInTheDocument();
  });
  it("an ordinary informational answer shows no indicator", () => {
    renderCard(doorMessage());
    expect(screen.queryByTestId("signoff")).toBeNull();
    expect(screen.queryByRole("region", { name: "Needs sign-off" })).toBeNull();
  });
  it("a not-covered answer shows no indicator", () => {
    renderCard(assistantMessage(out({ asks: [ask("a1", "EV charging")], not_covered: [{ ask_id: "a1", reason: "absent", handle: null, quote_fragments: null }] }), "Does Bellview have EV charging?", ["SOP03#4"]), [sourceFor("SOP03#4")]);
    expect(screen.queryByTestId("signoff")).toBeNull();
  });
  it("keeps the B1 guest reply and the partial-answer warning alongside it", async () => {
    const user = userEvent.setup();
    const door = claim({ id: "c2", ask_id: "a2", handle: "S2", text: "Door codes are never sent earlier than 12:00 PM.", quote_fragments: ["Never send door codes earlier than 12:00 PM on the arrival day"] });
    renderCard(assistantMessage(out({ asks: [ask("a1", "cancel the booking"), ask("a2", "door code"), ask("a3", "nightly rate")], claims: [GEL, door], not_covered: [{ ask_id: "a3", reason: "absent", handle: null, quote_fragments: null }] }),
      "Who can cancel? When can I send a door code? What is the nightly rate?", ["SOP05#3", "SOP01#3"]));
    expect(screen.getByTestId("status-banner")).toHaveTextContent("Partial answer");
    expect(screen.getByRole("region", { name: "Needs sign-off" })).toBeInTheDocument();
    expect(screen.getByTestId("abstention")).toBeInTheDocument();
    await user.click(await screen.findByRole("button", { name: /Draft a guest reply/ }));
    expect((screen.getByLabelText("Guest reply draft", { selector: "textarea" }) as HTMLTextAreaElement).value).toContain("[Needs approval from Guest Experience Lead");
  });
  it("is a labelled region with a heading and no interactive elements (readable on mobile, no keyboard trap)", () => {
    renderCard(assistantMessage(out({ asks: [ask("a1", "cancel the booking")], claims: [GEL] }), Q, ["SOP05#3"]));
    const note = screen.getByRole("region", { name: "Needs sign-off" });
    expect(within(note).getByRole("heading", { name: "Needs sign-off" })).toBeInTheDocument();
    expect(within(note).queryAllByRole("button")).toHaveLength(0);
    expect(vi.isMockFunction(globalThis.fetch)).toBe(false);
  });
});
