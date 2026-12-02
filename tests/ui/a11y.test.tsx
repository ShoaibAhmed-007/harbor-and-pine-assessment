import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import axe from "axe-core";
import { SESSION, assistantMessage, doorMessage, installFetch, sourceFor, sourcesHandler } from "./helpers";
import { ask, claim, emptyOutput } from "../unit/rag-fixtures";

vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: vi.fn(), refresh: vi.fn() }), useSearchParams: () => new URLSearchParams() }));
vi.mock("@/lib/supabase/browser", () => ({ createClient: () => ({ auth: { signOut: vi.fn() } }) }));
import ChatApp from "@/components/ChatApp";

// Automated checks for roles, names, landmarks, ARIA validity and labels. jsdom has no layout, so colour contrast is verified
// separately (palette ratios below) and mobile layout in a real browser.
async function violations(container: Element) {
  const r = await axe.run(container, { rules: { "color-contrast": { enabled: false } } });
  return r.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`);
}

describe("accessibility (axe-core, no layout)", () => {
  it("has no violations in the empty state", async () => {
    installFetch({ "GET /api/sessions": () => ({ json: { sessions: [SESSION] } }) });
    const { container } = render(<ChatApp email="a@example.com" />);
    await screen.findByRole("button", { name: "Door codes" });
    expect(await violations(container)).toEqual([]);
  });
  it("has no violations in a conversation with claims, a conflict banner, a template and a not-covered panel", async () => {
    const rich = assistantMessage({ ...emptyOutput(), asks: [ask("a1", "allowed to cancel a guest's booking"), ask("a2", "EV charging")],
      relationships: [{ ask_id: "a1", type: "contradiction", sources: [{ handle: "S1", quote_fragments: ["the Guest Experience Lead decides whether to cancel the booking"] }, { handle: "S2", quote_fragments: ["only the Operations Manager can cancel"] }] }],
      claims: [claim({ id: "c1", ask_id: "a1", kind: "template", template_id: "D1", handle: "S1", text: "x", quote_fragments: ["> Hi {first name}, we tried to place the refundable ${amount} security deposit hold for your stay"] })],
      not_covered: [{ ask_id: "a2", reason: "absent", handle: null, quote_fragments: null }] },
      "Who is allowed to cancel a guest's booking? Does Bellview have EV charging?", ["SOP05#3", "SOP07#3"], "rich");
    installFetch({ "GET /api/sessions": () => ({ json: { sessions: [SESSION] } }), "GET /api/sessions/*": () => ({ json: { session: { ...SESSION, messages: [
      { id: "u1", role: "user", status: null, content: "q", answer: null, citations: [] }, rich, doorMessage("d"),
      { id: "e1", role: "assistant", status: "error", content: "x", answer: null, citations: [] }] } } }), "GET /api/sources": sourcesHandler([sourceFor("SOP05#3"), sourceFor("SOP07#3"), sourceFor("SOP01#3")]) });
    const user = userEvent.setup();
    const { container } = render(<ChatApp email="a@example.com" />);
    await user.click(await screen.findByRole("button", { name: "Door codes" }));
    await screen.findAllByRole("region", { name: /SOP 05/ });
    await user.click(screen.getAllByRole("button", { name: "View full section" })[0]);
    expect(await violations(container)).toEqual([]);
  });
  it("the drawer dialog has no violations when open", async () => {
    installFetch({ "GET /api/sessions": () => ({ json: { sessions: [SESSION] } }) });
    const user = userEvent.setup();
    const { container } = render(<ChatApp email="a@example.com" />);
    await user.click(await screen.findByRole("button", { name: "Open conversations" }));
    expect(await violations(container)).toEqual([]);
  });
});

// WCAG 2.x contrast for the colour pairs the UI actually uses (jsdom cannot compute these from CSS).
const lum = (hex: string) => { const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)); return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]; };
const ratio = (a: string, b: string) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
describe("colour contrast of the palette pairs in use (WCAG AA, 4.5:1)", () => {
  const pairs: [string, string, string][] = [
    ["white on navy (header, user bubble, Approval badge)", "#ffffff", "#13294b"], ["white on pine (new conversation)", "#ffffff", "#1f5c45"],
    ["pine on emerald-50 (citation chip)", "#1f5c45", "#ecfdf5"], ["emerald-950 on emerald-50 (answered)", "#022c22", "#ecfdf5"],
    ["amber-950 on amber-50 (abstention)", "#451a03", "#fffbeb"], ["sky-950 on sky-50 (partial)", "#082f49", "#f0f9ff"],
    ["orange-950 on orange-50 (conflict)", "#431407", "#fff7ed"], ["red-950 on red-50 (error)", "#450a0a", "#fef2f2"],
    ["slate-700 on white (secondary text)", "#334155", "#ffffff"], ["slate-600 on slate-50 (help text)", "#475569", "#f8fafc"],
  ];
  for (const [name, fg, bg] of pairs) it(name, () => expect(ratio(fg, bg)).toBeGreaterThanOrEqual(4.5));
});
