import { describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import axe from "axe-core";
import AdminApp from "@/components/admin/AdminApp";
import type { AdminCallRow } from "@/lib/shared/admin";

// Call log tab (SPEC A10 "Logging", M4 task 2) against a scripted API (jsdom, no network).
function installApi(routes: Record<string, () => { status?: number; json?: unknown }>) {
  const calls: string[] = [];
  globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), "http://localhost");
    const key = `${(init?.method ?? "GET").toUpperCase()} ${url.pathname}`;
    calls.push(key);
    const h = routes[key];
    if (!h) return Response.json({ error: "not_found" }, { status: 404 });
    const r = h();
    return Response.json(r.json ?? {}, { status: r.status ?? 200 });
  }) as unknown as typeof fetch;
  return calls;
}
const ANSWER: AdminCallRow = { id: "c1", created_at: "2026-12-02T10:30:00Z", user_ref: "12345678", purpose: "answer", tier: 1, model: "chat-model-x", prompt_tokens: 1700, completion_tokens: 320, latency_ms: 5528,
  retrieval: { gate: { low_confidence: false, top_cosine: 0.62, max_lex_cov: 0.75, min_sim: 0.25, abstain_max_lex_cov: 0.5 },
    results: [{ section_key: "SOP01#3", rrf: 0.0325, vec_rank: 1, fts_rank: 2, cosine: 0.62, lex_cov: 0.75, via_xref: false }, { section_key: "SOP02#4.1", rrf: 0.0159, vec_rank: null, fts_rank: 5, cosine: 0.31, lex_cov: 0.4, via_xref: false }],
    tier2_reason: null, drops: { "claim:d2": 1, "claim:d5": 2 }, ask_fallback: false, status: "answered" } };
const EMBED: AdminCallRow = { id: "c2", created_at: "2026-12-02T10:29:59Z", user_ref: "12345678", purpose: "embedding", tier: null, model: "embed-model", prompt_tokens: null, completion_tokens: null, latency_ms: 210, retrieval: null };
const base = { "GET /api/admin/documents": () => ({ json: { documents: [] } }) };
const open = async () => { render(<AdminApp email="a@example.test" />); await userEvent.click(screen.getByRole("button", { name: "Call log" })); };

describe("admin call log tab", () => {
  it("lists calls with purpose, tier, model, tokens and latency, newest first", async () => {
    installApi({ ...base, "GET /api/admin/calls": () => ({ json: { calls: [ANSWER, EMBED] } }) });
    await open();
    const main = await screen.findByRole("table", { name: "Most recent model and embedding calls" });
    const rows = Array.from(main.querySelectorAll(":scope > thead > tr, :scope > tbody > tr"));   // not the nested retrieval tables
    expect(rows).toHaveLength(3);                                      // header + 2
    expect(rows[1]).toHaveTextContent("2026-12-02 10:30 UTC");
    for (const t of ["12345678", "answer", "1", "chat-model-x", "1700", "320", "5528 ms"]) expect(rows[1]).toHaveTextContent(t);
    expect(rows[2]).toHaveTextContent("embedding"); expect(rows[2]).toHaveTextContent("210 ms");
    expect(within(rows[2] as HTMLElement).queryByText("View")).toBeNull();            // no retrieval details for an embedding call
  });
  it("shows the retrieval metadata (gate, drops, per-section ranks and scores) on demand", async () => {
    installApi({ ...base, "GET /api/admin/calls": () => ({ json: { calls: [ANSWER] } }) });
    await open();
    await userEvent.click(await screen.findByText("View"));
    expect(screen.getByText(/Gate: passed; top cosine 0.620/)).toBeInTheDocument();
    expect(screen.getByText(/claim:d2 ×1, claim:d5 ×2/)).toBeInTheDocument();
    const sec = screen.getByRole("rowheader", { name: "SOP02#4.1" }).closest("tr")!;
    expect(sec).toHaveTextContent("—");                                // a null vector rank is shown as an em dash
    expect(sec).toHaveTextContent("0.0159");
  });
  it("renders typed fields only: an unexpected field in the response is never displayed", async () => {
    const leaky = { ...ANSWER, prompt: "SECRET-PROMPT", retrieval: { ...ANSWER.retrieval, answer: "SECRET-ANSWER" } };
    installApi({ ...base, "GET /api/admin/calls": () => ({ json: { calls: [leaky] } }) });
    await open();
    await userEvent.click(await screen.findByText("View"));
    expect(document.body.textContent).not.toContain("SECRET");
  });
  it("shows an empty state when there are no calls", async () => {
    installApi({ ...base, "GET /api/admin/calls": () => ({ json: { calls: [] } }) });
    await open();
    expect(await screen.findByText("No model or embedding calls have been logged yet.")).toBeInTheDocument();
    expect(screen.queryByRole("table")).toBeNull();
  });
  it("shows a clear error with a retry when the server refuses (403) or fails (500), without detail", async () => {
    let n = 0;
    installApi({ ...base, "GET /api/admin/calls": () => (++n === 1 ? { status: 500, json: { error: "internal_error", message: "Something went wrong. Please try again." } } : { json: { calls: [EMBED] } }) });
    await open();
    expect(await screen.findByTestId("error-notice")).toHaveTextContent("Something went wrong");
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("embedding")).toBeInTheDocument();
    installApi({ ...base, "GET /api/admin/calls": () => ({ status: 403, json: { error: "forbidden" } }) });
    await userEvent.click(screen.getByRole("button", { name: "Documents" }));
    await userEvent.click(screen.getByRole("button", { name: "Call log" }));
    expect(await screen.findByTestId("error-notice")).toHaveTextContent(/do not have access/);
  });
  it("has no axe violations with the table open", async () => {
    installApi({ ...base, "GET /api/admin/calls": () => ({ json: { calls: [ANSWER, EMBED] } }) });
    const { container } = render(<AdminApp email="a@example.test" />);
    await userEvent.click(screen.getByRole("button", { name: "Call log" }));
    await userEvent.click(await screen.findByText("View"));
    const r = await axe.run(container, { rules: { "color-contrast": { enabled: false } } });
    expect(r.violations.map((v) => `${v.id}: ${v.nodes.map((nn) => nn.target.join(" ")).join(", ")}`)).toEqual([]);
  });
});
