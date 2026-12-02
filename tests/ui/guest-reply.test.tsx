import { afterEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import AnswerCard from "@/components/AnswerCard";
import { SourcesProvider } from "@/components/SourcesContext";
import type { SourceInfo, UiMessage } from "@/lib/shared/types";
import { ask, claim, emptyOutput } from "../unit/rag-fixtures";
import { assistantMessage, doorMessage, sourceFor } from "./helpers";

afterEach(() => { vi.restoreAllMocks(); });
const renderCard = (msg: UiMessage, infos: SourceInfo[] = [sourceFor("SOP01#3")]) =>
  render(<SourcesProvider fetcher={async (ids) => infos.filter((i) => ids.includes(i.id))}><AnswerCard message={msg} answer={msg.answer!} /></SourcesProvider>);
const withClipboard = (writeText: (t: string) => Promise<void>) => Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
const out = (o: Partial<ReturnType<typeof emptyOutput>>) => ({ ...emptyOutput(), ...o });

describe("guest reply draft (optional)", () => {
  it("is collapsed by default and opens on request, with its text editable and the existing answer, chips and sources intact", async () => {
    const user = userEvent.setup();
    renderCard(doorMessage());
    expect(screen.queryByLabelText("Guest reply draft", { selector: "textarea" })).toBeNull();
    expect(await screen.findByRole("button", { name: /Draft a guest reply/ })).toHaveAttribute("aria-expanded", "false");
    await user.click(await screen.findByRole("button", { name: /Draft a guest reply/ }));
    const box = screen.getByLabelText("Guest reply draft", { selector: "textarea" }) as HTMLTextAreaElement;
    expect(box.value).toContain("Hi {guest first name},");
    expect(box.value).toContain("Door codes are never sent earlier than 12:00 PM on the arrival day.");
    expect(box.value).toContain("{your name}");
    expect(screen.getByTestId("status-banner")).toHaveTextContent("Answered");
    expect(await screen.findByRole("region", { name: /SOP 01: Guest Check-In/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Source SOP 01 · §3. Show source card" })).toBeInTheDocument();
  });
  it("copies the draft and says so (button and live status); copying an edited draft copies the edit", async () => {
    const user = userEvent.setup();
    const writeText = vi.fn().mockResolvedValue(undefined);
    withClipboard(writeText);
    renderCard(doorMessage());
    await user.click(await screen.findByRole("button", { name: /Draft a guest reply/ }));
    await user.click(screen.getByRole("button", { name: "Copy draft" }));
    await waitFor(() => expect(screen.getByTestId("copy-status")).toHaveTextContent("Draft copied to the clipboard."));
    expect(screen.getByTestId("copy-status")).toHaveAttribute("aria-live", "polite");
    expect(screen.getByRole("button", { name: "Copied ✓" })).toBeInTheDocument();
    expect(writeText).toHaveBeenCalledWith(expect.stringContaining("Door codes are never sent earlier than 12:00 PM"));
    const box = screen.getByLabelText("Guest reply draft", { selector: "textarea" });
    await user.clear(box); await user.type(box, "Edited draft");
    await user.click(screen.getByRole("button", { name: /Copied|Copy draft/ }));
    expect(writeText).toHaveBeenLastCalledWith("Edited draft");
  });
  it("when the clipboard is unavailable it says so and selects the text instead of claiming success", async () => {
    const user = userEvent.setup();
    withClipboard(vi.fn().mockRejectedValue(new Error("denied")));
    renderCard(doorMessage());
    await user.click(await screen.findByRole("button", { name: /Draft a guest reply/ }));
    await user.click(screen.getByRole("button", { name: "Copy draft" }));
    await waitFor(() => expect(screen.getByTestId("copy-status")).toHaveTextContent(/Copy is not available here/));
    expect(screen.queryByRole("button", { name: "Copied ✓" })).toBeNull();
  });
  it("partial answers mark what the SOPs do not cover and warn before sending", async () => {
    const user = userEvent.setup();
    const msg = assistantMessage(out({ asks: [ask("a1", "door code"), ask("a2", "nightly rate")], claims: [claim({ id: "c1", ask_id: "a1", handle: "S1", text: "Door codes are never sent earlier than 12:00 PM.",
      quote_fragments: ["Never send door codes earlier than 12:00 PM on the arrival day"] })], not_covered: [{ ask_id: "a2", reason: "absent", handle: null, quote_fragments: null }] }),
      "When can I send a door code? What is the nightly rate?", ["SOP01#3"]);
    renderCard(msg);
    await user.click(await screen.findByRole("button", { name: /Draft a guest reply/ }));
    expect((screen.getByLabelText("Guest reply draft", { selector: "textarea" }) as HTMLTextAreaElement).value).toContain('[Not covered by the SOPs: "nightly rate". Confirm before replying.]');
    expect(screen.getByRole("note", { name: "Before you send" })).toHaveTextContent(/not covered by the SOPs/);
  });
  it("a conflict offers no draft and explains why; the conflict block is still shown", () => {
    const msg = assistantMessage(out({ asks: [ask("a1", "allowed to cancel a guest's booking")], relationships: [{ ask_id: "a1", type: "contradiction", sources: [
      { handle: "S1", quote_fragments: ["the Guest Experience Lead decides whether to cancel the booking"] }, { handle: "S2", quote_fragments: ["only the Operations Manager can cancel"] }] }] }),
      "Who is allowed to cancel a guest's booking?", ["SOP05#3", "SOP07#3"]);
    renderCard(msg, [sourceFor("SOP05#3"), sourceFor("SOP07#3")]);
    expect(screen.getByTestId("guest-reply-unavailable")).toHaveTextContent(/conflict or are ambiguous/);
    expect(screen.queryByRole("button", { name: /Draft a guest reply/ })).toBeNull();
    expect(screen.getByRole("group", { name: "Conflict between SOPs" })).toBeInTheDocument();
  });
  it("a not-covered answer shows no draft control at all", () => {
    const msg = assistantMessage(out({ asks: [ask("a1", "EV charging")], not_covered: [{ ask_id: "a1", reason: "absent", handle: null, quote_fragments: null }] }), "Does Bellview have EV charging for guests?", ["SOP03#4"]);
    renderCard(msg, [sourceFor("SOP03#4")]);
    expect(screen.queryByTestId("guest-reply")).toBeNull();
    expect(screen.queryByTestId("guest-reply-unavailable")).toBeNull();
    expect(screen.getByTestId("abstention")).toBeInTheDocument();
  });
  it("a property-scoped answer's draft names the property stored with the answer, not the current selection", async () => {
    const user = userEvent.setup();
    window.localStorage.setItem("hp.property", "oak-street-cottage");           // the user has since switched
    const m = doorMessage();
    renderCard({ ...m, answer: { ...m.answer!, property_scope: "harbor-loft" } });
    await user.click(await screen.findByRole("button", { name: /Draft a guest reply/ }));
    expect(screen.getByText("The Harbor Loft", { selector: "strong" })).toBeInTheDocument();
    expect(screen.queryByText("Oak Street Cottage")).toBeNull();
    window.localStorage.clear();
  });
});
