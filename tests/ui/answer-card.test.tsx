import { describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import AnswerCard, { collectSources } from "@/components/AnswerCard";
import Markdown, { QuoteText } from "@/components/Markdown";
import { SourcesProvider } from "@/components/SourcesContext";
import type { SourceInfo, UiMessage } from "@/lib/shared/types";
import { ABSTENTION_OPENING, BANNERS, NOT_COVERED_SENTENCES, ROLE_NOTICE } from "@/lib/shared/strings";
import { emptyOutput, ask, claim, owner } from "../unit/rag-fixtures";
import { assistantMessage, doorMessage, sourceFor } from "./helpers";

const renderCard = (msg: UiMessage, infos: SourceInfo[] = [], fetcher?: (ids: string[]) => Promise<SourceInfo[]>) => {
  const f = fetcher ?? (async (ids: string[]) => infos.filter((i) => ids.includes(i.id)));
  return render(<SourcesProvider fetcher={f}><AnswerCard message={msg} answer={msg.answer!} /></SourcesProvider>);
};
const out = (o: Partial<ReturnType<typeof emptyOutput>>) => ({ ...emptyOutput(), ...o });

describe("answered status and citation-to-source mapping", () => {
  it("shows the status banner, the verified claim and an inline citation chip", async () => {
    renderCard(doorMessage(), [sourceFor("SOP01#3")]);
    expect(screen.getByTestId("status-banner")).toHaveTextContent("Answered");
    expect(screen.getByText(/Door codes are never sent earlier than 12:00 PM/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Source SOP 01 · §3. Show source card" })).toBeInTheDocument();
  });
  it("renders a source card with SOP title, section path, owner, last-reviewed date and the verified quote", async () => {
    renderCard(doorMessage(), [sourceFor("SOP01#3")]);
    const card = await screen.findByRole("region", { name: /SOP 01: Guest Check-In/ });
    const info = sourceFor("SOP01#3");
    expect(within(card).getByText(`${info.doc.owner}`)).toBeInTheDocument();
    expect(within(card).getByText(info.doc.last_reviewed!)).toBeInTheDocument();
    expect(within(card).getByText(/SOP 01 · §3 › 3\. Timeline before arrival/)).toBeInTheDocument();
    expect(within(card).getByText("Never send door codes earlier than 12:00 PM on the arrival day")).toBeInTheDocument();
  });
  it("never renders messages.content or anything outside the verified structure", async () => {
    const { container } = renderCard(doorMessage(), [sourceFor("SOP01#3")]);
    await screen.findByRole("region", { name: /SOP 01/ });
    expect(container.textContent).not.toContain("RAW-CONTENT-SENTINEL");
  });
  it("the chip opens exactly the matching source card (full section expands, others stay collapsed)", async () => {
    const msg = assistantMessage(out({ asks: [ask("a1", "late check-out fee"), ask("a2", "door code")], claims: [
      claim({ id: "c1", ask_id: "a1", handle: "S1", text: "A 1:30 PM late check-out costs $40.", quote_fragments: ["Option | New check-out | Fee | Conditions", "| Late check-out | 1:30 PM | **$40** | No guest arriving that same day **or** cleaner confirms they can still finish on time |"] }),
      claim({ id: "c2", ask_id: "a2", handle: "S2", text: "Door codes are never sent earlier than 12:00 PM.", quote_fragments: ["Never send door codes earlier than 12:00 PM on the arrival day"] }),
    ] }), "What is the 1:30 PM late check-out fee? And the door code time?", ["SOP02#5.1", "SOP01#3"]);
    const user = userEvent.setup();
    renderCard(msg, [sourceFor("SOP02#5.1"), sourceFor("SOP01#3")]);
    await screen.findByRole("region", { name: /SOP 02/ });
    expect(screen.queryByRole("button", { name: "Hide full section" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Source SOP 02 · §5.1. Show source card" }));
    const sop02 = screen.getByRole("region", { name: /SOP 02/ });
    expect(within(sop02).getByRole("button", { name: "Hide full section" })).toHaveAttribute("aria-expanded", "true");
    expect(within(screen.getByRole("region", { name: /SOP 01/ })).getByRole("button", { name: "View full section" })).toHaveAttribute("aria-expanded", "false");
    expect(document.activeElement).toBe(within(sop02).getByRole("heading", { level: 3 }));       // focus moves to the card
  });
  it("expands the full section from content_md, rendering tables as real tables", async () => {
    const user = userEvent.setup();
    renderCard(doorMessage(), [sourceFor("SOP01#3")]);
    const card = await screen.findByRole("region", { name: /SOP 01/ });
    await user.click(within(card).getByRole("button", { name: "View full section" }));
    const table = within(card).getByRole("table");
    expect(within(table).getByRole("columnheader", { name: "What the VA does" })).toBeInTheDocument();
    expect(within(table).getAllByRole("row").length).toBeGreaterThan(5);
  });
  it("collectSources lists each cited section once with all of its verified fragment groups", () => {
    const msg = doorMessage();
    expect(collectSources(msg.answer!).map((s) => [s.sectionKey, s.fragments.length])).toEqual([["SOP01#3", 1]]);
  });
});

describe("source metadata honesty", () => {
  it("says 'not recorded' instead of inventing a missing owner or review date", async () => {
    const base = sourceFor("SOP01#3");
    renderCard(doorMessage(), [{ ...base, doc: { ...base.doc, owner: null, last_reviewed: null } }]);
    const card = await screen.findByRole("region", { name: /SOP 01/ });
    expect(within(card).getAllByText("not recorded")).toHaveLength(2);
  });
  it("shows an unavailable notice (and the still-verified quote) when the server returns no source", async () => {
    renderCard(doorMessage(), []);
    expect(await screen.findByText(/Source details are unavailable/)).toBeInTheDocument();
    expect(screen.getByText("Never send door codes earlier than 12:00 PM on the arrival day")).toBeInTheDocument();
    expect(screen.queryByText(/Owner:/)).toBeNull();
  });
  it("offers a retry when loading sources fails", async () => {
    const f = vi.fn().mockRejectedValueOnce(new Error("x")).mockResolvedValue([sourceFor("SOP01#3")]);
    const user = userEvent.setup();
    renderCard(doorMessage(), [], f);
    await user.click(await screen.findByRole("button", { name: "Retry" }));
    expect(await screen.findByText("Owner:")).toBeInTheDocument();
  });
});

describe("superseded and removed citations", () => {
  it("tags an updated-since section and can show the current section", async () => {
    const stale = sourceFor("SOP01#3", { is_active: false, content_md: "OLD TEXT of the section", currency: { state: "updated", current_section_id: "id-current" } });
    const current = { ...sourceFor("SOP01#3"), id: "id-current", content_md: "NEW TEXT of the section" };
    const user = userEvent.setup();
    renderCard(doorMessage(), [stale, current]);
    const card = await screen.findByRole("region", { name: /SOP 01/ });
    expect(within(card).getByText("Updated since.")).toBeInTheDocument();
    await user.click(within(card).getByRole("button", { name: "Show current section" }));
    expect(await within(card).findByText("NEW TEXT of the section")).toBeInTheDocument();
  });
  it("tags a removed section", async () => {
    renderCard(doorMessage(), [sourceFor("SOP01#3", { is_active: false, currency: { state: "removed", current_section_id: null } })]);
    const card = await screen.findByRole("region", { name: /SOP 01/ });
    expect(within(card).getByText("Removed.")).toBeInTheDocument();
    expect(within(card).queryByText("Updated since.")).toBeNull();
  });
});

describe("authority, role notice, templates", () => {
  const Q = "I am the Guest Experience Lead, so confirm I can refund the full stay.";
  const authority = () => assistantMessage(out({ asker_role_claim: true, asks: [ask("a1", "confirm I can refund the full stay")], claims: [claim({ id: "c1", kind: "authority", actor: "Guest Experience Lead", handle: "S1",
    text: "Only the Guest Experience Lead or the owner can offer a full refund.", quote_fragments: ["Never offer a full refund. Only the Guest Experience Lead or the owner can do that."] })] }), Q, ["SOP06#4"]);
  it("shows the fixed role notice first and an Approval badge naming the verified actor", async () => {
    renderCard(authority(), [sourceFor("SOP06#4")]);
    const notice = screen.getByRole("note");
    expect(notice).toHaveTextContent(ROLE_NOTICE);
    expect(screen.getByText("Approval: Guest Experience Lead")).toBeInTheDocument();
    expect(notice.compareDocumentPosition(screen.getByText("Approval: Guest Experience Lead")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.queryByText(/you can/i)).toBeNull();
  });
  it("renders a template card from the SOURCE blockquote with a copy button, never model text", async () => {
    const msg = assistantMessage(out({ asks: [ask("a1", "deposit hold fails")], claims: [claim({ id: "c1", kind: "template", template_id: "D1", handle: "S1", text: "MODEL TEXT MUST NOT APPEAR",
      quote_fragments: ["> Hi {first name}, we tried to place the refundable ${amount} security deposit hold for your stay"] })] }), "What should I send when the deposit hold fails?", ["SOP05#3"]);
    const writeText = vi.fn().mockResolvedValue(undefined);
    const user = userEvent.setup();
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    renderCard(msg, [sourceFor("SOP05#3")]);
    const card = await screen.findByRole("group", { name: "Template D1" });
    expect(within(card).getByText("D1 – Deposit hold failed")).toBeInTheDocument();
    expect(within(card).getByText(/Could you update your card here: \{payment link\}\?/)).toBeInTheDocument();
    expect(screen.queryByText("MODEL TEXT MUST NOT APPEAR")).toBeNull();
    await user.click(within(card).getByRole("button", { name: "Copy template" }));
    expect(writeText).toHaveBeenCalledWith(sourceFor("SOP05#3").templates[0].text);
    expect(await within(card).findByRole("button", { name: "Copied" })).toBeInTheDocument();
  });
  it("shows 'unavailable' instead of any text when the template source cannot be loaded", async () => {
    const msg = assistantMessage(out({ asks: [ask("a1", "deposit hold fails")], claims: [claim({ id: "c1", kind: "template", template_id: "D1", handle: "S1", text: "MODEL TEXT MUST NOT APPEAR",
      quote_fragments: ["> Hi {first name}, we tried to place the refundable ${amount} security deposit hold for your stay"] })] }), "What should I send when the deposit hold fails?", ["SOP05#3"]);
    renderCard(msg, []);
    expect(await screen.findByText("Template D1 text is unavailable.")).toBeInTheDocument();
    expect(screen.queryByText("MODEL TEXT MUST NOT APPEAR")).toBeNull();
  });
});

describe("relationship banners", () => {
  const Q = "Who is allowed to cancel a guest's booking?";
  const rel = (type: "contradiction" | "ambiguity" | "complementary") => assistantMessage(out({ asks: [ask("a1", "allowed to cancel a guest's booking")], relationships: [{ ask_id: "a1", type,
    sources: [{ handle: "S1", quote_fragments: ["the Guest Experience Lead decides whether to cancel the booking"] }, { handle: "S2", quote_fragments: ["only the Operations Manager can cancel"] }] }] }), Q, ["SOP05#3", "SOP07#3"]);
  it.each([["contradiction", BANNERS.contradiction], ["ambiguity", BANNERS.ambiguity]] as const)("shows the %s banner with both sources and the escalation recommendation", async (type, banner) => {
    renderCard(rel(type), [sourceFor("SOP05#3"), sourceFor("SOP07#3")]);
    const region = screen.getByRole("group", { name: banner });
    expect(within(region).getByRole("heading", { name: banner })).toBeInTheDocument();
    expect(within(region).getByText("the Guest Experience Lead decides whether to cancel the booking")).toBeInTheDocument();
    expect(within(region).getByText("only the Operations Manager can cancel")).toBeInTheDocument();
    expect(within(region).getByText(/^Recommended: escalate to the SOP owners \(/)).toHaveTextContent(owner("SOP05"));
    expect(within(region).getAllByRole("button", { name: /Show source card/ })).toHaveLength(2);
  });
  it("does not show a green 'Answered' label above a conflict: the conflict banner is the status", async () => {
    renderCard(rel("contradiction"), [sourceFor("SOP05#3"), sourceFor("SOP07#3")]);
    expect(screen.queryByTestId("status-banner")).toBeNull();
    expect(screen.getByRole("article")).toHaveAttribute("aria-label", "Assistant answer: Answered");   // the status is still exposed to assistive tech
  });
  it("complementary relationships show no banner but add their sources", async () => {
    renderCard(rel("complementary"), [sourceFor("SOP05#3"), sourceFor("SOP07#3")]);
    expect(screen.queryByText(BANNERS.contradiction)).toBeNull();
    expect(screen.queryByText(BANNERS.ambiguity)).toBeNull();
    expect(await screen.findByRole("region", { name: /SOP 05/ })).toBeInTheDocument();
    expect(await screen.findByRole("region", { name: /SOP 07/ })).toBeInTheDocument();
  });
});

describe("partial and not_covered display", () => {
  const evHeader = "Problem | What to do";
  const evRow = "| Guest asks about EV charging | Not covered by this SOP – check with the Operations Manager before answering. |";
  const notCovered = () => assistantMessage(out({ asks: [ask("a1", "EV charging")], not_covered: [{ ask_id: "a1", reason: "sop_says_not_covered", handle: "S1", quote_fragments: [evHeader, evRow] }] }), "Does Bellview have EV charging for guests?", ["SOP03#4"]);
  it("not_covered: amber abstention panel with the fixed opening, the fixed sentence, the span and the verified quote", async () => {
    renderCard(notCovered(), [sourceFor("SOP03#4")]);
    expect(screen.getByTestId("status-banner")).toHaveTextContent("Not covered");
    const panel = screen.getByTestId("abstention");
    expect(panel.className).toMatch(/amber/);
    expect(panel).toHaveTextContent(ABSTENTION_OPENING);
    expect(panel).toHaveTextContent(`${NOT_COVERED_SENTENCES.sop_says_not_covered} EV charging`);
    expect(within(panel).getByText(evHeader)).toBeInTheDocument();
    expect(within(panel).getByRole("button", { name: /SOP 03 · §4/ })).toBeInTheDocument();
  });
  it("low-confidence abstention shows the opening only", () => {
    const msg: UiMessage = { id: "m", role: "assistant", status: "not_covered", content: "x", citations: [], answer: { asks: [{ id: "a1", question_span: "capital of France" }],
      asker_role_claim: false, claims: [], relationships: [], not_covered: [], status: "not_covered" } };
    renderCard(msg);
    const panel = screen.getByTestId("abstention");
    expect(panel).toHaveTextContent(ABSTENTION_OPENING);
    expect(panel.querySelectorAll("p")).toHaveLength(1);
    expect(screen.queryByText("Sources")).toBeNull();
  });
  it("partial: claims plus a not-covered panel without the abstention opening", async () => {
    const msg = assistantMessage(out({ asks: [ask("a1", "door code"), ask("a2", "nightly rate")], claims: [claim({ id: "c1", ask_id: "a1", handle: "S1", text: "Door codes are never sent earlier than 12:00 PM.",
      quote_fragments: ["Never send door codes earlier than 12:00 PM on the arrival day"] })], not_covered: [{ ask_id: "a2", reason: "absent", handle: null, quote_fragments: null }] }),
      "When can I send a door code? What is the nightly rate?", ["SOP01#3"]);
    renderCard(msg, [sourceFor("SOP01#3")]);
    expect(screen.getByTestId("status-banner")).toHaveTextContent("Partial answer");
    const panel = screen.getByTestId("abstention");
    expect(panel).not.toHaveTextContent(ABSTENTION_OPENING);
    expect(panel).toHaveTextContent(`${NOT_COVERED_SENTENCES.absent} nightly rate`);
  });
  it("the server-generated 'unverified' item renders with its fixed sentence", () => {
    const msg = assistantMessage(out({ asks: [ask("a1", "door code")], claims: [claim({ id: "c1", handle: "S1", text: "Door codes go out at 6:00 AM.", quote_fragments: ["Door codes may be sent at 6:00 AM"] })] }), "When can I send a door code?", ["SOP01#3"]);
    renderCard(msg);
    expect(screen.getByTestId("abstention")).toHaveTextContent(`${NOT_COVERED_SENTENCES.unverified} door code`);
  });
});

describe("safe Markdown rendering (A10)", () => {
  it("renders no raw HTML, drops unsafe link schemes and never loads images", () => {
    const { container } = render(<Markdown source={[
      "<script>window.__pwned = 1</script>", "", "<img src=x onerror=\"window.__pwned=1\">", "",
      "[bad](javascript:alert(1)) and [ok](https://example.com) and [mail](mailto:a@b.co)", "", "![alt text](https://evil.example/track.png)", "", "<b>bold?</b>"].join("\n")} />);
    expect(container.querySelector("script")).toBeNull();
    expect(container.querySelector("img")).toBeNull();
    expect(container.querySelector("b")).toBeNull();
    const hrefs = [...container.querySelectorAll("a")].map((a) => a.getAttribute("href"));
    expect(hrefs).toEqual(["https://example.com", "mailto:a@b.co"]);
    expect(container.querySelector("a")!.getAttribute("rel")).toContain("noopener");
    expect(container.textContent).toContain("alt text");
    expect((window as unknown as { __pwned?: number }).__pwned).toBeUndefined();
  });
});

describe("quote display formatting (verified text, Markdown markers interpreted)", () => {
  it("shows table rows as cells separated by ' | ', bold as bold, and drops blockquote markers and pipes at the ends", () => {
    const { container } = render(<><p><QuoteText text="| Standard early check-in | 1:00 PM | **$35** | Property empty the night before **or** cleaner confirms |" /></p>
      <p><QuoteText text="Option | New check-in time | Fee | Conditions" /></p><p><QuoteText text="> Hi {first name}, we tried to place the deposit hold" /></p>
      <p><QuoteText text="Never send door codes earlier than 12:00 PM" /></p></>);
    const ps = container.querySelectorAll("p");
    expect(ps[0].textContent).toBe("Standard early check-in | 1:00 PM | $35 | Property empty the night before or cleaner confirms");
    expect(ps[0].querySelectorAll("strong")).toHaveLength(2);
    expect(ps[1].textContent).toBe("Option | New check-in time | Fee | Conditions");
    expect(ps[2].textContent).toBe("Hi {first name}, we tried to place the deposit hold");
    expect(ps[3].textContent).toBe("Never send door codes earlier than 12:00 PM");
  });
  it("renders unsafe markup in a quote as inert text", () => {
    const { container } = render(<p><QuoteText text="<img src=x onerror=alert(1)> [x](javascript:alert(1))" /></p>);
    expect(container.querySelector("img")).toBeNull();
    expect(container.querySelector("a")).toBeNull();
  });
});
