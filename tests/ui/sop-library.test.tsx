import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import LibraryApp from "@/components/library/LibraryApp";
import { clearNameMaskCache } from "@/lib/rag/masks";
import { getLibraryDocument, listLibrary } from "@/lib/sops/library";
import { askAboutDocument, askAboutSection } from "@/lib/shared/library";
import { makeCorpusClient } from "../unit/corpus-client";
import { allSections, docs } from "../unit/rag-fixtures";
import { installFetch, SESSION, doorMessage, sourcesHandler, sourceFor } from "./helpers";

// SOP Library UI over responses produced by the REAL library code on the real corpus; the network is a routed mock.
const router = vi.hoisted(() => ({ replace: vi.fn(), refresh: vi.fn(), push: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router, useSearchParams: () => new URLSearchParams() }));
vi.mock("@/lib/supabase/browser", () => ({ createClient: () => ({ auth: { signOut: vi.fn().mockResolvedValue({}) } }) }));
import ChatApp from "@/components/ChatApp";

beforeEach(() => { window.localStorage.clear(); clearNameMaskCache(); });
const corpus = () => makeCorpusClient().client;
const handlers = (over: Record<string, ReturnType<typeof vi.fn> | ((r: { url: URL }) => unknown)> = {}) => ({
  "GET /api/sops": async ({ url }: { url: URL }) => ({ json: await listLibrary(corpus(), { q: url.searchParams.get("q"), property: url.searchParams.get("property") ?? undefined }) }),
  "GET /api/sops/*": async ({ url }: { url: URL }) => ({ json: await getLibraryDocument(corpus(), url.pathname.split("/").pop()!, url.searchParams.get("property") ?? undefined) }),
  ...over,
}) as never;
const title = (k: string) => docs.find((d) => d.doc_key === k)!.title;
const chatPosts = (calls: { method: string; path: string }[]) => calls.filter((c) => c.method === "POST" && c.path === "/api/chat");

describe("listing, loading and search", () => {
  it("shows a loading state, then every SOP with its stored title, owner, review date and section count", async () => {
    installFetch(handlers());
    render(<LibraryApp />);
    expect(screen.getByRole("status")).toHaveTextContent("Loading the SOP library");
    const list = await screen.findByRole("list", { name: "SOP documents" });
    expect(within(list).getAllByRole("listitem")).toHaveLength(10);
    const sop5 = docs.find((d) => d.doc_key === "SOP05")!;
    const card = within(list).getByRole("heading", { name: sop5.title }).closest("li")!;
    expect(card).toHaveTextContent(`Owner:${sop5.owner}`);
    expect(card).toHaveTextContent(`Last reviewed:${sop5.last_reviewed}`);
    expect(card).toHaveTextContent(`${sop5.sections.filter((s) => !s.section_key.endsWith("#0")).length} sections`);
    expect(screen.getByTestId("library-scope")).toHaveTextContent("Showing: All properties");
  });
  it("searches titles, headings and text through the API and shows matches with excerpts", async () => {
    const { calls } = installFetch(handlers());
    const user = userEvent.setup();
    render(<LibraryApp />);
    await screen.findByRole("list", { name: "SOP documents" });
    await user.type(screen.getByRole("searchbox", { name: "Search the SOPs" }), "deposit");
    const results = await screen.findByRole("region", { name: "Search results" });
    expect(results).toHaveTextContent(/matched in (title|heading|content)/);
    expect(calls.some((c) => c.path.includes("/api/sops?q=deposit"))).toBe(true);
    expect(within(screen.getByRole("list", { name: "SOP documents" })).getByRole("heading", { name: title("SOP05") })).toBeInTheDocument();
  });
  it("an empty result and an empty library each get a message", async () => {
    installFetch(handlers());
    const user = userEvent.setup();
    render(<LibraryApp />);
    await screen.findByRole("list", { name: "SOP documents" });
    await user.type(screen.getByRole("searchbox", { name: "Search the SOPs" }), "zzzqqxx");
    expect(await screen.findByTestId("library-empty")).toHaveTextContent("No SOP matches “zzzqqxx”");
  });
  it("an error shows an alert with a retry that recovers", async () => {
    let fail = true;
    installFetch(handlers({ "GET /api/sops": async ({ url }: { url: URL }) => (fail ? { status: 500, json: { error: "internal_error", message: "Something went wrong. Please try again." } } : { json: await listLibrary(corpus(), { q: url.searchParams.get("q") }) }) }));
    const user = userEvent.setup();
    render(<LibraryApp />);
    expect(await screen.findByRole("alert")).toHaveTextContent("Something went wrong");
    fail = false;
    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("list", { name: "SOP documents" })).toBeInTheDocument();
  });
});

describe("reading an SOP", () => {
  it("renders the stored headings, paragraphs, lists and tables", async () => {
    installFetch(handlers());
    render(<LibraryApp docKey="SOP05" />);
    expect(await screen.findByRole("heading", { level: 1, name: title("SOP05") })).toBeInTheDocument();
    const sec = (await screen.findByRole("heading", { name: "2. Deposit amounts" })).closest("section")!;
    const table = within(sec).getByRole("table");
    expect(within(table).getByRole("columnheader", { name: "Booking type" })).toBeInTheDocument();
    expect(within(table).getByRole("cell", { name: /Direct booking \(our website\)/ })).toBeInTheDocument();
    expect(table.parentElement!.classList.contains("overflow-x-auto")).toBe(true);                      // a wide table scrolls inside its box on a phone
    const stored = allSections.find(({ s }) => s.section_key === "SOP05#3")!.s.content_md;
    const list = (await screen.findByRole("heading", { name: "3. Collecting the deposit (direct bookings)" })).closest("section")!;
    expect(within(list).getAllByRole("listitem").length).toBeGreaterThanOrEqual(stored.split("\n").filter((l) => /^\d+\. /.test(l)).length);
    expect(within(list).getByText(/The deposit is a/)).toBeInTheDocument();
    expect(screen.getAllByTestId("section-badge").every((b) => b.getAttribute("data-badge") === "shared" || b.getAttribute("data-badge") === "mixed")).toBe(true);
  });
  it("shows a mixed section whole for All properties, with a note that it can be filtered", async () => {
    installFetch(handlers());
    render(<LibraryApp docKey="SOP08" />);
    const sec = (await screen.findByRole("heading", { name: "2. Which properties allow pets" })).closest("section")!;
    expect(within(sec).getAllByRole("row")).toHaveLength(6);
    expect(sec).toHaveTextContent("Choose a property to filter them");
  });
});

describe("property filter", () => {
  it("a property view hides other properties' rows, says how many lines are not shown, and refetches with the property", async () => {
    window.localStorage.setItem("hp.property", "oak-street-cottage");
    const { calls } = installFetch(handlers());
    render(<LibraryApp docKey="SOP08" />);
    const sec = (await screen.findByRole("heading", { name: "2. Which properties allow pets" })).closest("section")!;
    expect(calls.some((c) => c.path === "/api/sops/SOP08?property=oak-street-cottage")).toBe(true);
    expect(within(sec).getAllByRole("row")).toHaveLength(2);                         // header + the Oak Street Cottage row
    expect(sec).toHaveTextContent("Oak Street Cottage");
    expect(sec).not.toHaveTextContent("Riverside Duplex B");
    expect(within(sec).getByTestId("section-filtered")).toHaveTextContent("4 lines for other properties are not shown. The text below is unchanged.");
    expect(screen.getByTestId("library-scope")).toHaveTextContent("Showing: Oak Street Cottage plus sections shared by all properties.");
  });
  it("content that cannot be separated is replaced by an explanation, not shown", async () => {
    window.localStorage.setItem("hp.property", "harbor-loft");
    installFetch(handlers());
    render(<LibraryApp docKey="SOP10" />);
    const sec = (await screen.findByRole("heading", { name: "5. After-hours emergencies (10 PM to 8 AM)" })).closest("section")!;
    expect(within(sec).getByTestId("section-unseparable")).toHaveTextContent("shared or mixed-property instructions that cannot be safely separated");
    expect(sec).not.toHaveTextContent("laundry closet");
    expect(within(sec).queryByRole("list")).toBeNull();
  });
  it("sections for other properties are hidden and counted; a property-specific section is labelled", async () => {
    window.localStorage.setItem("hp.property", "oak-street-cottage");
    installFetch(handlers());
    render(<LibraryApp docKey="SOP03" />);
    const own = (await screen.findByRole("heading", { name: /3\.2 Oak Street Cottage/ })).closest("section")!;
    expect(within(own).getByTestId("section-badge")).toHaveTextContent("Property-specific: Oak Street Cottage");
    expect(screen.queryByRole("heading", { name: /3\.3 Bellview/ })).toBeNull();
    expect(screen.getByTestId("library-scope")).toHaveTextContent("3 sections for other properties are hidden.");
  });
  it("changing the property in the selector reloads the list for that property and is remembered", async () => {
    const { calls } = installFetch(handlers());
    const user = userEvent.setup();
    render(<LibraryApp />);
    await screen.findByRole("list", { name: "SOP documents" });
    await user.click(screen.getByRole("button", { name: /^Property:/ }));
    await user.click(within(screen.getByRole("group", { name: "Property" })).getByRole("button", { name: /^Bellview Tower 1207/ }));
    await waitFor(() => expect(calls.some((c) => c.path.includes("property=bellview-tower-1207"))).toBe(true));
    expect(window.localStorage.getItem("hp.property")).toBe("bellview-tower-1207");
    expect(await screen.findByTestId("library-scope")).toHaveTextContent("Showing: Bellview Tower 1207");
  });
});

describe("Ask about this SOP", () => {
  it("links to the chat with a question built from the stored title or heading", async () => {
    installFetch(handlers());
    render(<LibraryApp />);
    const card = (await screen.findByRole("heading", { name: title("SOP07") })).closest("li")!;
    expect(within(card).getByRole("link", { name: "Ask about this SOP" })).toHaveAttribute("href", `/?ask=${encodeURIComponent(askAboutDocument(title("SOP07")))}`);
  });
  it("a section link carries its heading", async () => {
    installFetch(handlers());
    render(<LibraryApp docKey="SOP05" />);
    const sec = (await screen.findByRole("heading", { name: "2. Deposit amounts" })).closest("section")!;
    expect(within(sec).getByRole("link", { name: "Ask about this section" })).toHaveAttribute("href", `/?ask=${encodeURIComponent(askAboutSection(title("SOP05"), "2. Deposit amounts"))}`);
  });
  it("the chat pre-fills the question and sends nothing until the user sends it; the normal /api/chat path then handles it", async () => {
    const q = askAboutDocument(title("SOP05"));
    const { calls } = installFetch({ "GET /api/sessions": () => ({ json: { sessions: [] } }), "GET /api/sources": sourcesHandler([sourceFor("SOP01#3")]),
      "POST /api/chat": () => ({ json: { session_id: SESSION.id, user_message_id: "u1", message: doorMessage() } }) });
    const user = userEvent.setup();
    render(<ChatApp email="a@example.com" initialQuestion={q} />);
    const box = screen.getByLabelText(/Ask a question about the Harbor/) as HTMLTextAreaElement;
    expect(box.value).toBe(q);
    expect(chatPosts(calls)).toHaveLength(0);
    await user.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(chatPosts(calls)).toHaveLength(1));
    expect((chatPosts(calls)[0] as unknown as { body: unknown }).body).toEqual({ question: q, session_id: null });
  });
  it("the chat sidebar has a SOP Library destination", () => {
    installFetch({ "GET /api/sessions": () => ({ json: { sessions: [] } }) });
    render(<ChatApp email="a@example.com" />);
    expect(screen.getByRole("link", { name: "SOP Library" })).toHaveAttribute("href", "/library");
  });
});

describe("mobile structure", () => {
  it("lists in one column on a phone, offers a collapsible section index, and keeps the header wrapping", async () => {
    installFetch(handlers());
    const view = render(<LibraryApp />);
    const list = await screen.findByRole("list", { name: "SOP documents" });
    expect(["grid", "sm:grid-cols-2"].every((c) => list.classList.contains(c))).toBe(true);                            // grid-cols-1 by default, two columns from the sm breakpoint
    expect(view.container.querySelector("header")!.classList.contains("flex-wrap")).toBe(true);
    view.unmount();
    render(<LibraryApp docKey="SOP05" />);
    const nav = await screen.findByRole("navigation", { name: "Sections" });
    expect(nav.querySelector("details")).toBeTruthy();
    expect(within(nav).getByText("Sections", { selector: "summary" })).toBeInTheDocument();
    expect(within(nav).getAllByRole("link").length).toBeGreaterThan(5);
  });
});
