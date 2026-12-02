import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { GENERIC_ERROR, ABSTENTION_OPENING } from "@/lib/shared/strings";
import { SUGGESTED_QUESTIONS } from "@/components/EmptyState";
import { PROGRESS_STEPS, STEP_ADVANCE_MS } from "@/components/ProgressSteps";
import type { UiMessage } from "@/lib/shared/types";
import { DOOR_Q, SESSION, doorMessage, installFetch, sourceFor, sourcesHandler, type Handler } from "./helpers";

const router = vi.hoisted(() => ({ replace: vi.fn(), refresh: vi.fn(), push: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router, useSearchParams: () => new URLSearchParams() }));
vi.mock("@/lib/supabase/browser", () => ({ createClient: () => ({ auth: { signOut: vi.fn().mockResolvedValue({}) } }) }));
import ChatApp from "@/components/ChatApp";

const SID = SESSION.id;
const sources = sourcesHandler([sourceFor("SOP01#3")]);
const base = (over: Record<string, Handler> = {}) => ({ "GET /api/sessions": () => ({ json: { sessions: [] } }), "GET /api/sources": sources, ...over });
const chatOk = (msg: UiMessage = doorMessage()): Handler => () => ({ json: { session_id: SID, user_message_id: "u1", message: msg } });
const composer = () => screen.getByLabelText(/Ask a question about the Harbor/);
const postCalls = (c: { method: string; path: string; body?: unknown }[]) => c.filter((x) => x.method === "POST" && x.path === "/api/chat");

beforeEach(() => { router.replace.mockClear(); router.refresh.mockClear(); });
afterEach(() => { vi.useRealTimers(); });

describe("empty state and sending", () => {
  it("shows the five static suggested questions and sends one when clicked", async () => {
    const { calls } = installFetch(base({ "POST /api/chat": chatOk() }));
    const user = userEvent.setup();
    render(<ChatApp email="a@example.com" />);
    expect(screen.getAllByRole("button", { name: (n) => SUGGESTED_QUESTIONS.includes(n) })).toHaveLength(5);
    await user.click(screen.getByRole("button", { name: SUGGESTED_QUESTIONS[0] }));
    await screen.findByTestId("status-banner");
    expect(postCalls(calls)[0].body).toEqual({ question: SUGGESTED_QUESTIONS[0], session_id: null });
  });
  it("sends a typed question, renders the verified answer with its chip and source card, and continues the same session", async () => {
    const { calls } = installFetch(base({ "POST /api/chat": chatOk() }));
    const user = userEvent.setup();
    render(<ChatApp email="a@example.com" />);
    await user.type(composer(), DOOR_Q);
    await user.click(screen.getByRole("button", { name: "Send" }));
    expect(await screen.findByText(/Door codes are never sent earlier than 12:00 PM/)).toBeInTheDocument();
    expect(screen.getByText(DOOR_Q)).toBeInTheDocument();
    expect(await screen.findByRole("region", { name: /SOP 01: Guest Check-In/ })).toBeInTheDocument();
    await user.type(composer(), "Second question");
    await user.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(postCalls(calls)).toHaveLength(2));
    expect(postCalls(calls)[1].body).toEqual({ question: "Second question", session_id: SID });
  });
  it("shows Searching SOPs, then Verifying citations while the single request is pending, and disables the composer", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let release!: () => void;
    installFetch(base({ "POST /api/chat": () => new Promise((res) => { release = () => res(Response.json({ session_id: SID, user_message_id: "u1", message: doorMessage() })); }) }));
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    render(<ChatApp email="a@example.com" />);
    await user.type(composer(), DOOR_Q);
    await user.click(screen.getByRole("button", { name: "Send" }));
    const progress = await screen.findByTestId("progress");
    expect(progress).toHaveTextContent(PROGRESS_STEPS[0]);
    expect(progress.querySelector('[aria-current="step"]')).toHaveTextContent("Searching SOPs");
    expect(composer()).toHaveAttribute("disabled");
    expect(screen.getByRole("button", { name: "Working…" })).toHaveAttribute("disabled");
    act(() => { vi.advanceTimersByTime(STEP_ADVANCE_MS + 100); });
    expect(progress.querySelector('[aria-current="step"]')).toHaveTextContent("Verifying citations");
    await act(async () => { release(); });
    await screen.findByTestId("status-banner");
    expect(screen.queryByTestId("progress")).toBeNull();
  });
  it("prevents duplicate submissions while a turn is pending (UX guard only)", async () => {
    let release!: () => void;
    const { calls } = installFetch(base({ "POST /api/chat": () => new Promise((res) => { release = () => res(Response.json({ session_id: SID, user_message_id: "u", message: doorMessage() })); }) }));
    render(<ChatApp email="a@example.com" />);
    fireEvent.change(composer(), { target: { value: DOOR_Q } });
    fireEvent.submit(composer().closest("form")!);
    fireEvent.submit(composer().closest("form")!);
    fireEvent.keyDown(composer(), { key: "Enter" });
    await waitFor(() => expect(postCalls(calls)).toHaveLength(1));
    await act(async () => { release(); });
    await screen.findByTestId("status-banner");
    expect(postCalls(calls)).toHaveLength(1);
  });
  it("single-flight guard: two sends dispatched in the same tick produce exactly one request", async () => {
    let release!: () => void;
    const { calls } = installFetch(base({ "POST /api/chat": () => new Promise((res) => { release = () => res(Response.json({ session_id: SID, user_message_id: "u", message: doorMessage() })); }) }));
    render(<ChatApp email="a@example.com" />);
    const btn = screen.getByRole("button", { name: SUGGESTED_QUESTIONS[0] });
    act(() => { btn.click(); btn.click(); });                 // both handlers run before React re-renders: only the guard can stop the second
    await waitFor(() => expect(postCalls(calls)).toHaveLength(1));
    await act(async () => { release(); });
    await screen.findByTestId("status-banner");
    expect(postCalls(calls)).toHaveLength(1);
  });
  it("Enter sends, Shift+Enter does not, empty input cannot be sent", async () => {
    const { calls } = installFetch(base({ "POST /api/chat": chatOk() }));
    const user = userEvent.setup();
    render(<ChatApp email="a@example.com" />);
    expect(screen.getByRole("button", { name: "Send" })).toHaveAttribute("disabled");
    await user.type(composer(), "line one{Shift>}{Enter}{/Shift}line two");
    expect(postCalls(calls)).toHaveLength(0);
    expect((composer() as HTMLTextAreaElement).value).toBe("line one\nline two");
    await user.type(composer(), "{Enter}");
    await waitFor(() => expect(postCalls(calls)).toHaveLength(1));
  });
  it("limits the question box to 2000 characters", () => {
    installFetch(base());
    render(<ChatApp email="a@example.com" />);
    expect(composer()).toHaveAttribute("maxlength", "2000");
  });
  it("renders a not_covered low-confidence answer as an abstention, not an error", async () => {
    const lowConf: UiMessage = { id: "m9", role: "assistant", status: "not_covered", content: ABSTENTION_OPENING, citations: [], answer: { asks: [{ id: "a1", question_span: "capital of France" }], asker_role_claim: false,
      claims: [], relationships: [], not_covered: [], status: "not_covered" } };
    installFetch(base({ "POST /api/chat": chatOk(lowConf) }));
    const user = userEvent.setup();
    render(<ChatApp email="a@example.com" />);
    await user.type(composer(), "What is the capital of France?{Enter}");
    expect(await screen.findByTestId("abstention")).toHaveTextContent(ABSTENTION_OPENING);
    expect(screen.queryByTestId("error-notice")).toBeNull();
  });
  it("refuses to render a malformed answer payload and shows an error instead", async () => {
    installFetch(base({ "POST /api/chat": chatOk({ ...doorMessage(), answer: { claims: "nope" } as never }) }));
    const user = userEvent.setup();
    render(<ChatApp email="a@example.com" />);
    await user.type(composer(), "q{Enter}");
    expect(await screen.findByTestId("error-notice")).toHaveTextContent(GENERIC_ERROR);
    expect(screen.queryByTestId("status-banner")).toBeNull();
  });
});

describe("errors, retry, timeout and rate limits (distinct from not_covered)", () => {
  it("a recorded upstream failure (502) shows the persisted error turn as an alert with retry, never as an abstention", async () => {
    const errMsg: UiMessage = { id: "e1", role: "assistant", status: "error", content: GENERIC_ERROR, answer: null, citations: [] };
    let first = true;
    const { calls } = installFetch(base({
      "POST /api/chat": () => { if (first) { first = false; return { status: 502, json: { error: "upstream_error", message: GENERIC_ERROR, session_id: SID, user_message_id: "u1", assistant_message_id: "e1" } }; } return { json: { session_id: SID, user_message_id: "u2", message: doorMessage() } }; },
      "GET /api/sessions/*": () => ({ json: { session: { ...SESSION, messages: [{ id: "u1", role: "user", status: null, content: DOOR_Q, answer: null, citations: [] }, errMsg] } } }),
    }));
    const user = userEvent.setup();
    render(<ChatApp email="a@example.com" />);
    await user.type(composer(), `${DOOR_Q}{Enter}`);
    const alert = await screen.findByTestId("error-notice");
    expect(alert).toHaveTextContent(GENERIC_ERROR);
    expect(alert).toHaveAttribute("role", "alert");
    expect(screen.queryByTestId("abstention")).toBeNull();
    expect(screen.queryByText(ABSTENTION_OPENING)).toBeNull();
    await user.click(within(alert).getByRole("button", { name: "Try again" }));
    expect(await screen.findByTestId("status-banner")).toHaveTextContent("Answered");
    expect(postCalls(calls)[1].body).toEqual({ question: DOOR_Q, session_id: SID });
  });
  it("a 504 timeout is shown with the server's fixed message", async () => {
    installFetch(base({ "POST /api/chat": () => ({ status: 504, json: { error: "timeout", message: GENERIC_ERROR } }) }));
    const user = userEvent.setup();
    render(<ChatApp email="a@example.com" />);
    await user.type(composer(), "q{Enter}");
    expect(await screen.findByTestId("error-notice")).toHaveTextContent(GENERIC_ERROR);
  });
  it("a client-side timeout and a network failure show their own messages and allow retry without duplicating the question", async () => {
    let n = 0;
    const { fn } = installFetch(base({ "POST /api/chat": chatOk() }));
    const real = fn.getMockImplementation()!;
    fn.mockImplementation(async (input, init) => {
      if (String(input) === "/api/chat") { n++; if (n === 1) throw new DOMException("t", "TimeoutError"); if (n === 2) throw new TypeError("fetch failed"); }
      return real(input, init);
    });
    const user = userEvent.setup();
    render(<ChatApp email="a@example.com" />);
    await user.type(composer(), "q?{Enter}");
    expect(await screen.findByText("The request took too long. Please try again.")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText(/Could not reach the server/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByTestId("status-banner")).toBeInTheDocument();
    expect(screen.getAllByText("q?")).toHaveLength(1);              // the question bubble was reused, not re-added
  });
  it("429 shows the wait message with a countdown and only enables retry when it reaches zero", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let n = 0;
    const { calls } = installFetch(base({ "POST /api/chat": () => (n++ === 0 ? { status: 429, json: { error: "rate_limited", message: "Too many requests. Try again in 3 seconds.", retry_after: 3 }, headers: { "Retry-After": "3" } } : { json: { session_id: SID, user_message_id: "u", message: doorMessage() } }) }));
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    render(<ChatApp email="a@example.com" />);
    await user.type(composer(), "q{Enter}");
    const alert = await screen.findByTestId("error-notice");
    expect(alert).toHaveTextContent("Too many requests. Try again in 3 seconds.");
    const retry = within(alert).getByRole("button", { name: /Try again \(3s\)/ });
    expect(retry).toHaveAttribute("disabled");
    act(() => { vi.advanceTimersByTime(1000); });
    expect(alert).toHaveTextContent("Try again in 2 seconds.");
    act(() => { vi.advanceTimersByTime(2100); });
    expect(alert).toHaveTextContent("You can try again now.");
    await user.click(within(alert).getByRole("button", { name: "Try again" }));
    await screen.findByTestId("status-banner");
    expect(postCalls(calls)).toHaveLength(2);
  });
  it("409 (turn in progress) and 400 show the server message; 400 offers no retry", async () => {
    let code = 409;
    installFetch(base({ "POST /api/chat": () => ({ status: code, json: { error: "x", message: code === 409 ? "The previous question in this conversation is still being answered." : "The request is not valid." } }) }));
    const user = userEvent.setup();
    render(<ChatApp email="a@example.com" />);
    await user.type(composer(), "q{Enter}");
    expect(await screen.findByText(/still being answered/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Try again" })).toBeInTheDocument();
    code = 400;
    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("The request is not valid.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  });
  it("401 sends the user to the login page", async () => {
    installFetch(base({ "POST /api/chat": () => ({ status: 401, json: { error: "unauthorized" } }) }));
    const user = userEvent.setup();
    render(<ChatApp email="a@example.com" />);
    await user.type(composer(), "q{Enter}");
    await waitFor(() => expect(router.replace).toHaveBeenCalledWith("/login"));
  });
});

describe("history, rename, delete and isolation", () => {
  const history = (): UiMessage[] => [{ id: "u1", role: "user", status: null, content: DOOR_Q, answer: null, citations: [] }, doorMessage("a1"),
    { id: "u2", role: "user", status: null, content: "Another", answer: null, citations: [] }, { id: "e1", role: "assistant", status: "error", content: GENERIC_ERROR, answer: null, citations: [] }];
  const withSession = (over: Record<string, Handler> = {}) => installFetch(base({
    "GET /api/sessions": () => ({ json: { sessions: [SESSION, { ...SESSION, id: "44444444-4444-4444-8444-444444444444", title: "Older chat", updated_at: new Date(Date.now() - 3 * 86_400_000).toISOString() }] } }),
    "GET /api/sessions/*": () => ({ json: { session: { ...SESSION, messages: history() } } }), ...over }));

  it("lists history grouped by day and loads an existing conversation with answers and a persisted error turn", async () => {
    withSession();
    const user = userEvent.setup();
    render(<ChatApp email="a@example.com" />);
    const nav = await screen.findByRole("navigation", { name: "Conversation history" });
    expect(within(nav).getByRole("heading", { name: "Today" })).toBeInTheDocument();
    expect(within(nav).getByRole("heading", { name: "Previous 7 days" })).toBeInTheDocument();
    await user.click(within(nav).getByRole("button", { name: "Door codes" }));
    expect(await screen.findByText(/Door codes are never sent earlier than 12:00 PM/)).toBeInTheDocument();
    expect(screen.getByText("Another")).toBeInTheDocument();
    const alert = screen.getByTestId("error-notice");
    expect(alert).toHaveTextContent(GENERIC_ERROR);
    expect(within(alert).getByRole("button", { name: "Try again" })).toBeInTheDocument();     // retry offered on the last, failed turn
    expect(within(nav).getByRole("button", { name: "Door codes" })).toHaveAttribute("aria-current", "true");
  });
  it("a stored message with a malformed answer shows an error notice, never a partially rendered answer", async () => {
    withSession({ "GET /api/sessions/*": () => ({ json: { session: { ...SESSION, messages: [{ id: "u1", role: "user", status: null, content: "q", answer: null, citations: [] },
      { id: "bad", role: "assistant", status: "answered", content: "RAW-CONTENT-SENTINEL", answer: { claims: "nope", status: "answered" }, citations: [] }] } } }) });
    const user = userEvent.setup();
    render(<ChatApp email="a@example.com" />);
    await user.click(await screen.findByRole("button", { name: "Door codes" }));
    expect(await screen.findByTestId("error-notice")).toHaveTextContent(GENERIC_ERROR);
    expect(screen.queryByTestId("status-banner")).toBeNull();
    expect(screen.queryByText(/RAW-CONTENT-SENTINEL/)).toBeNull();
  });
  it("New conversation clears the thread and returns to the empty state", async () => {
    withSession();
    const user = userEvent.setup();
    render(<ChatApp email="a@example.com" />);
    await user.click(await screen.findByRole("button", { name: "Door codes" }));
    await screen.findByText("Another");
    await user.click(screen.getByRole("button", { name: "New conversation" }));
    expect(screen.queryByText("Another")).toBeNull();
    expect(screen.getByRole("list", { name: "Suggested questions" })).toBeInTheDocument();
  });
  it("renames a conversation through PATCH with only the title and updates the list", async () => {
    const { calls } = withSession({ "PATCH /api/sessions/*": ({ body }) => ({ json: { session: { ...SESSION, title: (body as { title: string }).title } } }) });
    const user = userEvent.setup();
    render(<ChatApp email="a@example.com" />);
    await user.click(await screen.findByRole("button", { name: "Rename conversation Door codes" }));
    const input = screen.getByLabelText("New title for Door codes");
    await user.clear(input);
    await user.type(input, "Lockbox questions{Enter}");
    expect(await screen.findByRole("button", { name: "Lockbox questions" })).toBeInTheDocument();
    expect(calls.find((c) => c.method === "PATCH")).toMatchObject({ path: `/api/sessions/${SID}`, body: { title: "Lockbox questions" } });
  });
  it("Escape cancels a rename without calling the API", async () => {
    const { calls } = withSession();
    const user = userEvent.setup();
    render(<ChatApp email="a@example.com" />);
    await user.click(await screen.findByRole("button", { name: "Rename conversation Door codes" }));
    await user.type(screen.getByLabelText("New title for Door codes"), "zzz{Escape}");
    expect(screen.getByRole("button", { name: "Door codes" })).toBeInTheDocument();
    expect(calls.some((c) => c.method === "PATCH")).toBe(false);
  });
  it("deletes only after confirmation, then resets the thread if it was open", async () => {
    const { calls } = withSession({ "DELETE /api/sessions/*": () => ({ status: 204 }) });
    const user = userEvent.setup();
    render(<ChatApp email="a@example.com" />);
    await user.click(await screen.findByRole("button", { name: "Door codes" }));
    await screen.findByText("Another");
    await user.click(screen.getByRole("button", { name: "Delete conversation Door codes" }));
    expect(calls.some((c) => c.method === "DELETE")).toBe(false);                // not yet
    await user.click(within(screen.getByRole("group", { name: "Confirm deleting Door codes" })).getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Door codes" })).toBeNull());
    expect(calls.find((c) => c.method === "DELETE")!.path).toBe(`/api/sessions/${SID}`);
    expect(screen.queryByText("Another")).toBeNull();
  });
  it("cancelling a delete keeps the conversation", async () => {
    const { calls } = withSession();
    const user = userEvent.setup();
    render(<ChatApp email="a@example.com" />);
    await user.click(await screen.findByRole("button", { name: "Delete conversation Door codes" }));
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.getByRole("button", { name: "Door codes" })).toBeInTheDocument();
    expect(calls.some((c) => c.method === "DELETE")).toBe(false);
  });
  it("another user's (or a missing) conversation is a 404: the UI shows a neutral notice and no data", async () => {
    withSession({ "GET /api/sessions/*": () => ({ status: 404, json: { error: "session_not_found", message: "Conversation not found." } }) });
    const user = userEvent.setup();
    render(<ChatApp email="a@example.com" />);
    await user.click(await screen.findByRole("button", { name: "Door codes" }));
    expect(await screen.findByText("That conversation no longer exists.")).toBeInTheDocument();
    expect(screen.queryByText("Another")).toBeNull();
  });
  it("sidebar API failures are shown in the sidebar without breaking the page", async () => {
    withSession({ "DELETE /api/sessions/*": () => ({ status: 500, json: { error: "internal_error", message: GENERIC_ERROR } }) });
    const user = userEvent.setup();
    render(<ChatApp email="a@example.com" />);
    await user.click(await screen.findByRole("button", { name: "Delete conversation Door codes" }));
    await user.click(within(screen.getByRole("group", { name: "Confirm deleting Door codes" })).getByRole("button", { name: "Delete" }));
    expect(await within(screen.getByRole("complementary", { name: "Conversations" })).findByRole("alert")).toHaveTextContent(GENERIC_ERROR);
    expect(screen.getByRole("button", { name: "Door codes" })).toBeInTheDocument();
  });
});

describe("header, sign-out and the mobile drawer", () => {
  it("shows the user menu with the signed-in email and signs out to /login", async () => {
    installFetch(base());
    const onSignOut = vi.fn().mockResolvedValue(undefined);
    const user = userEvent.setup();
    render(<ChatApp email="a@example.com" onSignOut={onSignOut} />);
    expect(screen.getByRole("heading", { level: 1, name: "Harbor & Pine Ops Assistant" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /Account menu for a@example.com/ }));
    expect(screen.getByText("Signed in as a@example.com")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Sign out" }));
    expect(onSignOut).toHaveBeenCalled();
    await waitFor(() => expect(router.replace).toHaveBeenCalledWith("/login"));
  });
  it("the account menu closes with Escape", async () => {
    installFetch(base());
    const user = userEvent.setup();
    render(<ChatApp email="a@example.com" />);
    await user.click(screen.getByRole("button", { name: /Account menu/ }));
    await user.keyboard("{Escape}");
    expect(screen.queryByText("Sign out")).toBeNull();
  });
  it("the drawer opens as a modal dialog with focus inside, traps Tab, and Escape closes it and makes the page inert behind it", async () => {
    installFetch(base({ "GET /api/sessions": () => ({ json: { sessions: [SESSION] } }) }));
    const user = userEvent.setup();
    render(<ChatApp email="a@example.com" />);
    await screen.findByRole("button", { name: "Door codes" });
    const open = screen.getByRole("button", { name: "Open conversations" });
    await user.click(open);
    const dialog = screen.getByRole("dialog", { name: "Conversations" });
    expect(dialog).toHaveAttribute("aria-modal", "true");
    expect(dialog.contains(document.activeElement)).toBe(true);
    expect(composer().closest("[inert]")).not.toBeNull();
    for (let i = 0; i < 12; i++) { await user.tab(); expect(dialog.contains(document.activeElement)).toBe(true); }       // focus cannot escape
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(composer().closest("[inert]")).toBeNull();
  });
  it("selecting a conversation from the drawer closes it", async () => {
    installFetch(base({ "GET /api/sessions": () => ({ json: { sessions: [SESSION] } }), "GET /api/sessions/*": () => ({ json: { session: { ...SESSION, messages: [] } } }) }));
    const user = userEvent.setup();
    render(<ChatApp email="a@example.com" />);
    await screen.findByRole("button", { name: "Door codes" });
    await user.click(screen.getByRole("button", { name: "Open conversations" }));
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Door codes" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });
});
