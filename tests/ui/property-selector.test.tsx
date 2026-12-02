import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { DOOR_Q, SESSION, doorMessage, installFetch, sourceFor, sourcesHandler } from "./helpers";

const router = vi.hoisted(() => ({ replace: vi.fn(), refresh: vi.fn(), push: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router, useSearchParams: () => new URLSearchParams() }));
vi.mock("@/lib/supabase/browser", () => ({ createClient: () => ({ auth: { signOut: vi.fn().mockResolvedValue({}) } }) }));
import ChatApp from "@/components/ChatApp";

const SID = SESSION.id;
const handlers = () => ({
  "GET /api/sessions": () => ({ json: { sessions: [] } }), "GET /api/sources": sourcesHandler([sourceFor("SOP01#3")]),
  "POST /api/chat": () => ({ json: { session_id: SID, user_message_id: "u1", message: doorMessage() } }),
});
const composer = () => screen.getByLabelText(/Ask a question about the Harbor/);
const chatBodies = (calls: { method: string; path: string; body?: unknown }[]) => calls.filter((c) => c.method === "POST" && c.path === "/api/chat").map((c) => c.body);
const pick = async (user: ReturnType<typeof userEvent.setup>, name: string) => {
  await user.click(screen.getByRole("button", { name: /^Property:/ }));
  await user.click(within(screen.getByRole("group", { name: "Property" })).getByRole("button", { name: new RegExp(`^${name}`) }));
};

beforeEach(() => { window.localStorage.clear(); });

describe("property selector controls the retrieval scope", () => {
  it("offers exactly the canonical properties, defaults to all properties, and shows the active scope next to the composer", async () => {
    installFetch(handlers());
    const user = userEvent.setup();
    render(<ChatApp email="a@example.com" />);
    expect(screen.getByTestId("scope-indicator")).toHaveTextContent("Answering for: All properties");
    await user.click(screen.getByRole("button", { name: /^Property: All properties/ }));
    const group = screen.getByRole("group", { name: "Property" });
    expect(within(group).getAllByRole("button").map((b) => b.textContent?.replace(/(Rainforest|Coastal|Woodland|Highland|Sunlit|Valley).*$/, "").replace("✓", "").trim()))
      .toEqual(["All properties", "The Harbor Loft", "Oak Street Cottage", "Bellview Tower 1207", "Riverside Duplex A", "Riverside Duplex B"]);
    expect(group).toHaveTextContent(/not live weather/);
  });
  it("sends the property as its own request field only when one is selected; all properties leaves the request unchanged", async () => {
    const { calls } = installFetch(handlers());
    const user = userEvent.setup();
    render(<ChatApp email="a@example.com" />);
    await user.type(composer(), DOOR_Q); await user.click(screen.getByRole("button", { name: "Send" }));
    await screen.findByTestId("status-banner");
    await pick(user, "Oak Street Cottage");
    expect(screen.getByTestId("scope-indicator")).toHaveTextContent("Answering for: Oak Street Cottage");
    await user.type(composer(), "Second question"); await user.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(chatBodies(calls)).toHaveLength(2));
    expect(chatBodies(calls)[0]).toEqual({ question: DOOR_Q, session_id: null });
    expect(chatBodies(calls)[1]).toEqual({ question: "Second question", session_id: SID, property: "oak-street-cottage" });   // dedicated field; the question text is untouched
  });
  it("changing the property never rewrites earlier messages or answers: each message keeps the scope it was asked under", async () => {
    installFetch(handlers());
    const user = userEvent.setup();
    render(<ChatApp email="a@example.com" />);
    await user.type(composer(), DOOR_Q); await user.click(screen.getByRole("button", { name: "Send" }));
    await screen.findByTestId("status-banner");
    const thread = () => screen.getByRole("main", { name: "Conversation" });
    const before = thread().innerHTML;
    expect(within(thread()).getByTestId("message-scope")).toHaveTextContent("Asked for: All properties");
    await pick(user, "The Harbor Loft");
    expect(thread().innerHTML).toBe(before);                                           // nothing in the existing conversation changed
    await user.type(composer(), "Another question"); await user.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(within(thread()).getAllByTestId("message-scope")).toHaveLength(2));
    expect(within(thread()).getAllByTestId("message-scope").map((e) => e.textContent)).toEqual(["Asked for: All properties", "Asked for: The Harbor Loft"]);
    expect(thread().innerHTML.startsWith(before.slice(0, before.length - 20))).toBe(true);   // the earlier part of the thread is byte-for-byte the same
  });
  it("persists the selection in the browser and restores it; an unknown stored value falls back to all properties", async () => {
    installFetch(handlers());
    const user = userEvent.setup();
    const first = render(<ChatApp email="a@example.com" />);
    await pick(user, "Bellview Tower 1207");
    expect(window.localStorage.getItem("hp.property")).toBe("bellview-tower-1207");
    first.unmount();
    render(<ChatApp email="a@example.com" />);
    expect(screen.getByTestId("scope-indicator")).toHaveTextContent("Answering for: Bellview Tower 1207");
    expect(screen.getByRole("button", { name: /^Property: Bellview Tower 1207/ })).toBeInTheDocument();
  });
  it("an unknown stored value falls back to all properties", () => {
    window.localStorage.setItem("hp.property", "not-a-property");
    installFetch(handlers());
    render(<ChatApp email="a@example.com" />);
    expect(screen.getByTestId("scope-indicator")).toHaveTextContent("Answering for: All properties");
  });
});
