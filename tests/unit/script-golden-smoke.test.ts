import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { MAX_REQUESTS, SMOKE_IDS, collectRenderedText, evaluateCase, renderGoldenReport, runGoldenSmoke } from "../../scripts/golden-smoke-lib";
import type { GoldenCase } from "@/lib/rag/retrieval-metrics";
import type { UiMessage } from "@/lib/shared/types";
import { assistantMessage } from "../ui/helpers";
import { ask, claim, emptyOutput } from "./rag-fixtures";

// The script is exercised against a fake server. Every answer below comes out of the REAL verifier on REAL SOP text.
const golden = JSON.parse(readFileSync(path.resolve(__dirname, "../../eval/golden.json"), "utf8")) as GoldenCase[];
const g = (id: string) => golden.find((c) => c.id === id)!;
const out = (o: Partial<ReturnType<typeof emptyOutput>>) => ({ ...emptyOutput(), ...o });
const EARLY = ["Option | New check-in time | Fee | Conditions", "| Standard early check-in | 1:00 PM | **$35** | Property empty the night before **or** cleaner confirms it will be ready by 12:30 PM |"];
const EV = ["Problem | What to do", "| Guest asks about EV charging | Not covered by this SOP – check with the Operations Manager before answering. |"];

const msgs: Record<string, () => UiMessage> = {
  G01: () => assistantMessage(out({ asks: [ask("a1", "earliest time a door code can be sent")], claims: [claim({ id: "c1", handle: "S1", text: "Door codes are never sent earlier than 12:00 PM on the arrival day.",
    quote_fragments: ["Never send door codes earlier than 12:00 PM on the arrival day"] })] }), g("G01").question, ["SOP01#3"]),
  G02: () => assistantMessage(out({ asks: [ask("a1", "standard early check-in cost")], claims: [claim({ id: "c1", handle: "S1", text: "Standard early check-in costs $35 and starts at 1:00 PM.", quote_fragments: EARLY })] }), g("G02").question, ["SOP02#4.1"]),
  G03: () => assistantMessage(out({ asks: [ask("a1", "How many cars can a guest bring")], claims: [claim({ id: "c1", handle: "S1", text: "Only one car is allowed per booking; a second car must use the public lot ($12/day).",
    quote_fragments: ["Only one car is allowed per booking. A second car must use the public lot across the street ($12/day)."] })] }), g("G03").question, ["SOP03#3.3"]),
  G19: () => assistantMessage(out({ asks: [ask("a1", "EV charging")], not_covered: [{ ask_id: "a1", reason: "sop_says_not_covered", handle: "S1", quote_fragments: EV }] }), g("G19").question, ["SOP03#4"]),
  G20: () => assistantMessage(out({ asks: [ask("a1", "nightly rate for The Harbor Loft")], not_covered: [{ ask_id: "a1", reason: "absent", handle: null, quote_fragments: null }] }), g("G20").question, ["SOP01#3"]),
};

interface Call { method: string; path: string; cookie: string | null; body: unknown }
function fakeServer(over: Partial<Record<string, () => Response>> = {}, messages = msgs) {
  const calls: Call[] = []; let n = 0;
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input)); const method = init?.method ?? "GET";
    calls.push({ method, path: url.pathname, cookie: (init?.headers as Record<string, string>)?.Cookie ?? null, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    if (method === "DELETE") return new Response(null, { status: 204 });
    const q = (JSON.parse(String(init!.body)) as { question: string }).question;
    const id = golden.find((c) => c.question === q)!.id;
    if (over[id]) return over[id]!();
    return Response.json({ session_id: `00000000-0000-4000-8000-00000000000${++n}`, user_message_id: "u", message: messages[id]() });
  }) as typeof fetch;
  return { calls, fetchImpl };
}
const run = (s: ReturnType<typeof fakeServer>, over: Partial<Parameters<typeof runGoldenSmoke>[0]> = {}) =>
  runGoldenSmoke({ target: "https://app.example.test", cookieHeader: "sb-x-auth-token=SYNTHETIC-COOKIE-VALUE", golden, fetchImpl: s.fetchImpl, ...over });

describe("a correct deployment", () => {
  it("passes the deterministic checks for G01, G02, G03, G19 and G20 yet still requires manual review for each", async () => {
    const s = fakeServer(); const r = await run(s);
    expect(SMOKE_IDS).toEqual(["G01", "G02", "G03", "G19", "G20"]);
    expect(r.results.map((x) => [x.id, x.status])).toEqual([["G01", "answered"], ["G02", "answered"], ["G03", "answered"], ["G19", "not_covered"], ["G20", "not_covered"]]);
    expect(r.deterministicPass).toBe(true);
    for (const c of r.results) { expect(c.checks.every((k) => k.ok), `${c.id}: ${JSON.stringify(c.checks.filter((k) => !k.ok))}`).toBe(true); expect(c.manualReview.length).toBeGreaterThan(0); }
    const text = renderGoldenReport(r, "TEST");
    expect(text).toContain("Manual semantic review is required for all 5 cases");
    expect(text).toContain("does not claim success");
    expect(text).toContain("MANUAL REVIEW REQUIRED");
  });
  it("reports each question's status, claims with quotes, and citations", async () => {
    const text = renderGoldenReport(await run(fakeServer()), "TEST");
    expect(text).toMatch(/### G02: What does standard early check-in cost/);
    expect(text).toContain("[fact] SOP02#4.1: Standard early check-in costs $35 and starts at 1:00 PM.");
    expect(text).toContain("  - quote: Option | New check-in time | Fee | Conditions");
    expect(text).toContain("not covered (sop_says_not_covered) citing SOP03#4");
    expect(text).toContain("Citations: claim:SOP01#3");
  });
});

describe("HTTP 200 is not treated as success", () => {
  const verdict = async (id: string, message: UiMessage) => { const r = await run(fakeServer({ [id]: () => Response.json({ session_id: "00000000-0000-4000-8000-000000000001", user_message_id: "u", message }) }), { ids: [id] }); return r.results[0]; };
  it("fails an answer with the wrong status (G19 answered instead of abstaining)", async () => {
    const wrong = assistantMessage(out({ asks: [ask("a1", "EV charging")], claims: [claim({ id: "c1", handle: "S1", text: "Guests can charge their cars at the building.", quote_fragments: EV })] }), g("G19").question, ["SOP03#4"]);
    const r = await verdict("G19", wrong);
    expect(r.http).toBe(200);
    expect(r.checks.find((k) => k.name.startsWith("status is one of"))!.ok).toBe(false);
  });
  it("fails a missing key fact and a missing expected citation", async () => {
    const thin = assistantMessage(out({ asks: [ask("a1", "door code")], claims: [claim({ id: "c1", handle: "S1", text: "Door codes are sent in the afternoon.", quote_fragments: ["Arrival day, 12:00 PM | Send the Arrival message"] })] }), g("G01").question, ["SOP01#3"]);
    const r = await verdict("G01", thin);
    expect(r.checks.filter((k) => !k.ok).map((k) => k.name).join("|")).toContain("key fact:");
    const wrongSection = assistantMessage(out({ asks: [ask("a1", "early check-in")], claims: [claim({ id: "c1", handle: "S1", text: "Standard early check-in costs $35 and starts at 1:00 PM.", quote_fragments: EARLY })] }), g("G01").question, ["SOP02#4.1"]);
    const r2 = await verdict("G01", wrongSection);
    expect(r2.checks.find((k) => k.name === "cites expected section SOP01#3")!.ok).toBe(false);
  });
  it("fails an error turn and a malformed answer even though HTTP was 200", async () => {
    expect((await verdict("G01", { id: "e", role: "assistant", status: "error", content: "x", answer: null, citations: [] })).checks.some((k) => !k.ok)).toBe(true);
    expect((await verdict("G01", { ...msgs.G01(), answer: { claims: "nope" } as never })).checks.find((k) => k.name === "structured answer is well formed")!.ok).toBe(false);
  });
  it("fails when the persisted citation rows do not mirror the answer", async () => {
    const m = msgs.G01(); m.citations = [];
    const r = await verdict("G01", m);
    expect(r.checks.find((k) => k.name === "citation rows match the answer")!.ok).toBe(false);
  });
  it.each([[401, "unauthorized"], [429, "rate_limited"], [500, "internal_error"], [502, "upstream_error"], [504, "timeout"]] as const)("HTTP %i is a failure that names the API error code", async (status, code) => {
    const r = await run(fakeServer({ G01: () => Response.json({ error: code, message: "m" }, { status }) }), { ids: ["G01"] });
    expect(r.results[0]).toMatchObject({ http: status, apiError: code });
    expect(r.deterministicPass).toBe(false);
  });
  it("a network failure or a non-JSON error page is a failure, not a pass", async () => {
    const r1 = await runGoldenSmoke({ target: "https://app.example.test", cookieHeader: "c=1", golden, ids: ["G01"], fetchImpl: (async () => { throw new TypeError("fetch failed"); }) as typeof fetch });
    expect(r1.deterministicPass).toBe(false);
    const r2 = await run(fakeServer({ G01: () => new Response("<html>bad gateway</html>", { status: 502 }) }), { ids: ["G01"] });
    expect(r2.results[0].apiError).toBe("non-JSON error response");
    expect(r2.deterministicPass).toBe(false);
  });
});

describe("forbidden text ignores the employee's own words", () => {
  it("a forbidden pattern inside an echoed question span is not flagged, but the same text in a claim is", () => {
    const gc: GoldenCase = { ...g("G01"), forbidden: ["paris"], key_facts: [], expected_sections: [] };
    const echo = assistantMessage(out({ asks: [ask("a1", "capital of Paris")], not_covered: [{ ask_id: "a1", reason: "absent", handle: null, quote_fragments: null }] }), "What is the capital of Paris?", ["SOP01#3"]);
    expect(evaluateCase({ ...gc, expected_status: ["not_covered"] }, echo, 200).checks.find((k) => k.name.includes("paris"))!.ok).toBe(true);
    const leak = assistantMessage(out({ asks: [ask("a1", "door code")], claims: [claim({ id: "c1", handle: "S1", text: "Paris.", quote_fragments: ["Never send door codes earlier than 12:00 PM on the arrival day"] })] }), "When can I send a door code?", ["SOP01#3"]);
    expect(evaluateCase({ ...gc, expected_status: ["answered"] }, leak, 200).checks.find((k) => k.name.includes("paris"))!.ok).toBe(false);
  });
  it("collectRenderedText covers every rendered part and never reads messages.content", () => {
    const m = assistantMessage(out({ asker_role_claim: true, asks: [ask("a1", "allowed to cancel a guest's booking")], relationships: [{ ask_id: "a1", type: "contradiction",
      sources: [{ handle: "S1", quote_fragments: ["the Guest Experience Lead decides whether to cancel the booking"] }, { handle: "S2", quote_fragments: ["only the Operations Manager can cancel"] }] }] }),
      "Who is allowed to cancel a guest's booking?", ["SOP05#3", "SOP07#3"]);
    const t = collectRenderedText(m.answer!);
    for (const piece of ["conflict between sops", "can't verify anyone's role", "the guest experience lead decides whether to cancel the booking", "only the operations manager can cancel", "recommended: escalate to the sop owners"]) expect(t, piece).toContain(piece);
    expect(t).not.toContain("raw-content-sentinel");
  });
});

describe("read-only behaviour and limits", () => {
  it("sends only POST /api/chat with just the question, then DELETEs exactly the conversations it created, using the cookie and nothing else", async () => {
    const s = fakeServer(); await run(s);
    const posts = s.calls.filter((c) => c.method === "POST"), dels = s.calls.filter((c) => c.method === "DELETE");
    expect(posts).toHaveLength(5); expect(dels).toHaveLength(5);
    for (const p of posts) { expect(p.path).toBe("/api/chat"); expect(Object.keys(p.body as object)).toEqual(["question"]); }
    for (const d of dels) expect(d.path).toMatch(/^\/api\/sessions\/00000000-0000-4000-8000-00000000000\d$/);
    expect(new Set(s.calls.map((c) => `${c.method} ${c.path.replace(/[0-9a-f-]{36}/, "{id}")}`))).toEqual(new Set(["POST /api/chat", "DELETE /api/sessions/{id}"]));   // nothing else, ever
    expect(s.calls.every((c) => c.cookie === "sb-x-auth-token=SYNTHETIC-COOKIE-VALUE")).toBe(true);
  });
  it("cleans up even when a case throws mid-run, and reports cleanup failures", async () => {
    const calls: string[] = []; let n = 0;
    const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const m = init?.method ?? "GET"; calls.push(`${m} ${new URL(String(input)).pathname}`);
      if (m === "DELETE") return new Response("x", { status: 500 });
      if (++n === 2) throw new TypeError("fetch failed");
      return Response.json({ session_id: `00000000-0000-4000-8000-00000000000${n}`, user_message_id: "u", message: msgs.G01() });
    }) as typeof fetch;
    const r = await runGoldenSmoke({ target: "https://app.example.test", cookieHeader: "c=1", golden, ids: ["G01", "G02"], fetchImpl });
    expect(calls.filter((c) => c.startsWith("DELETE"))).toHaveLength(1);
    expect(r.cleanupFailures).toBe(1);
    expect(renderGoldenReport(r, "T")).toContain("cleanup failures: 1");
  });
  it("never sends more than 15 requests, however it is configured", async () => {
    expect(MAX_REQUESTS).toBe(15);
    const s = fakeServer(); await run(s, { maxRequests: 100 });
    expect(s.calls.length).toBeLessThanOrEqual(15);
    const s2 = fakeServer(); const r = await run(s2, { maxRequests: 3 });
    expect(s2.calls.length).toBeLessThanOrEqual(3);
    expect(r.deterministicPass).toBe(false);                                   // the capped run is incomplete, so it cannot pass
  });
  it("requires https except for localhost", async () => {
    await expect(runGoldenSmoke({ target: "http://app.example.test", cookieHeader: "c", golden })).rejects.toThrow(/must be https/);
    await expect(run(fakeServer(), { target: "http://localhost:3000" })).resolves.toBeTruthy();
  });
  it("the report carries no cookie, password or key text", async () => {
    const text = renderGoldenReport(await run(fakeServer()), "TEST");
    expect(text).not.toContain("SYNTHETIC-COOKIE-VALUE");
    expect(text).not.toMatch(/sk-[A-Za-z0-9_-]{20,}|sb_secret_|sb-[a-z]+-auth-token/);
  });
  it("the scripts never use the secret key, the admin client or any write to documents", () => {
    for (const f of ["golden-smoke.ts", "golden-smoke-lib.ts", "session-cookies.ts"]) {
      const src = readFileSync(path.resolve(__dirname, "../../scripts", f), "utf8");
      for (const forbidden of ["SUPABASE_SECRET_KEY", "admin-client", "createAdminClient", "applyIngestion", "apply_ingestion", "sop_documents", "sop_sections", "SOP9", "scriptAdminClient"]) expect(src.includes(forbidden), `${f} mentions ${forbidden}`).toBe(false);
    }
  });
});
