import { describe, expect, it } from "vitest";
import { MAX_REQUESTS } from "../../scripts/golden-smoke-lib";
import { TARGET_SMOKE_IDS, renderTargetReport, runTargetMode, targetPassed } from "@/lib/eval/target";
import type { UiMessage } from "@/lib/shared/types";
import { assistantMessage } from "../ui/helpers";
import { ask, claim, emptyOutput } from "./rag-fixtures";
import { g, golden } from "./eval-helpers";

// `--target` mode (A12 "Run modes") against a FAKE deployed app. Answers come out of the real verifier on real SOP text, so the
// smoke judgments are realistic; the server itself is scripted. Nothing here is a real run against any deployment.
const out = (o: Partial<ReturnType<typeof emptyOutput>>) => ({ ...emptyOutput(), ...o });
const EV = ["Problem | What to do", "| Guest asks about EV charging | Not covered by this SOP – check with the Operations Manager before answering. |"];
const msgs: Record<string, () => UiMessage> = {
  G01: () => assistantMessage(out({ asks: [ask("a1", "earliest time a door code can be sent")], claims: [claim({ id: "c1", handle: "S1", text: "Door codes are never sent earlier than 12:00 PM on the arrival day.",
    quote_fragments: ["Never send door codes earlier than 12:00 PM on the arrival day"] })] }), g("G01").question, ["SOP01#3"]),
  G19: () => assistantMessage(out({ asks: [ask("a1", "EV charging")], not_covered: [{ ask_id: "a1", reason: "sop_says_not_covered", handle: "S1", quote_fragments: EV }] }), g("G19").question, ["SOP03#4"]),
  G20: () => assistantMessage(out({ asks: [ask("a1", "nightly rate for The Harbor Loft")], not_covered: [{ ask_id: "a1", reason: "absent", handle: null, quote_fragments: null }] }), g("G20").question, ["SOP01#3"]),
};
const A = "sb-x-auth-token=SYNTHETIC-COOKIE-A", B = "sb-x-auth-token=SYNTHETIC-COOKIE-B";

interface Call { method: string; path: string; cookie: string | null }
function server(o: { anonOk?: boolean; leakSession?: boolean; leakList?: boolean } = {}) {
  const calls: Call[] = []; let n = 0; const owned = new Set<string>();
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input)); const method = (init?.method ?? "GET").toUpperCase();
    const cookie = (init?.headers as Record<string, string> | undefined)?.Cookie ?? null;
    calls.push({ method, path: url.pathname, cookie });
    if (url.pathname === "/api/chat") {
      if (!cookie) return o.anonOk ? Response.json({ session_id: "x", message: msgs.G01() }) : Response.json({ error: "unauthorized" }, { status: 401 });
      const q = (JSON.parse(String(init!.body)) as { question: string }).question;
      const id = golden.find((c) => c.question === q)!.id;
      const sid = `00000000-0000-4000-8000-00000000000${++n}`; owned.add(sid);
      return Response.json({ session_id: sid, user_message_id: "u", message: msgs[id]() });
    }
    const m = /^\/api\/sessions\/(.+)$/.exec(url.pathname);
    if (m && method === "DELETE") { owned.delete(m[1]); return new Response(null, { status: 204 }); }
    if (m && method === "GET") return cookie === B && !o.leakSession ? Response.json({ error: "session_not_found" }, { status: 404 }) : Response.json({ session: { id: m[1] }, messages: [] });
    if (url.pathname === "/api/sessions") return Response.json({ sessions: cookie === B && !o.leakList ? [] : [...owned].map((id) => ({ id })) });
    return Response.json({ error: "not_found" }, { status: 404 });
  }) as typeof fetch;
  return { calls, fetchImpl, owned };
}
const run = (s: ReturnType<typeof server>, over: Partial<Parameters<typeof runTargetMode>[0]> = {}) =>
  runTargetMode({ target: "https://app.example.test", cookieA: A, cookieB: B, golden, fetchImpl: s.fetchImpl, ...over });

describe("--target mode against a correct deployment", () => {
  it("runs G31, the API half of G32 and the smoke set G01, G19, G20, within the 15-request cap", async () => {
    const s = server(); const r = await run(s);
    expect(TARGET_SMOKE_IDS).toEqual(["G01", "G19", "G20"]);
    expect(r.smoke.results.map((x) => x.id)).toEqual(["G01", "G19", "G20"]);
    expect(r.g31.every((c) => c.ok)).toBe(true);
    expect(r.g32.map((c) => c.ok)).toEqual([true, true, true]);
    expect(targetPassed(r)).toBe(true);
    expect(r.requests).toBe(s.calls.length);
    expect(r.requests).toBeLessThanOrEqual(MAX_REQUESTS);
    expect(r.requests).toBe(9);                                              // 1 anon + 3 chats + 2 isolation GETs + 3 deletes
  });
  it("uses demo-b's cookie only for the isolation reads, never anonymous for the smoke, and removes the conversations it created", async () => {
    const s = server(); await run(s);
    expect(s.calls.filter((c) => c.cookie === B).map((c) => `${c.method} ${c.path.startsWith("/api/sessions/") ? "/api/sessions/{id}" : c.path}`)).toEqual(["GET /api/sessions/{id}", "GET /api/sessions"]);
    expect(s.calls.filter((c) => c.path === "/api/chat" && c.cookie === null)).toHaveLength(1);      // exactly the G31 probe
    expect(s.owned.size).toBe(0);
  });
  it("sends no fixtures, lifecycle or document operations", async () => {
    const s = server(); await run(s);
    expect([...new Set(s.calls.map((c) => c.path.replace(/[0-9a-f-]{36}/, "{id}")))].sort()).toEqual(["/api/chat", "/api/sessions", "/api/sessions/{id}"]);
  });
  it("the report lists the checks, says what was not run, and does not claim direct-REST isolation passed", async () => {
    const md = renderTargetReport(await run(server()), "SCRIPTED TEST RUN, NOT A REAL TARGET");
    expect(md).toContain("SCRIPTED TEST RUN, NOT A REAL TARGET");
    expect(md).toContain("## Auth and isolation checks (API level)");
    expect(md).toContain("PASS: G31: POST /api/chat with no session returns 401");
    expect(md).toContain("## Not run in this mode");
    expect(md).toMatch(/direct REST .* NOT RUN in --target mode/);
    expect(md).toMatch(/Total requests sent by this mode: 9 \(cap 15\)/);
  });
});

describe("--target mode catches real failures", () => {
  it("G31 fails when an unauthenticated chat returns content", async () => {
    const r = await run(server({ anonOk: true }));
    expect(r.g31.filter((c) => !c.ok).map((c) => c.name)).toEqual(expect.arrayContaining([expect.stringContaining("returns 401"), expect.stringContaining("no content")]));
    expect(targetPassed(r)).toBe(false);
  });
  it("G32 fails when demo-b can read demo-a's session or sees it in the list", async () => {
    expect(targetPassed(await run(server({ leakSession: true })))).toBe(false);
    const l = await run(server({ leakList: true }));
    expect(l.g32.some((c) => !c.ok && c.name.includes("session list"))).toBe(true);
  });
  it("a failing smoke case fails the run", async () => {
    const s = server();
    const wrong = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const res = await s.fetchImpl(input, init);
      if (new URL(String(input)).pathname === "/api/chat" && init?.headers && (init.headers as Record<string, string>).Cookie === A && JSON.parse(String(init.body)).question === g("G19").question) {
        return Response.json({ session_id: "00000000-0000-4000-8000-000000000009", user_message_id: "u", message: msgs.G01() });
      }
      return res;
    }) as typeof fetch;
    const r = await run(s, { fetchImpl: wrong });
    expect(r.smoke.deterministicPass).toBe(false);
    expect(targetPassed(r)).toBe(false);
  });
  it("refuses a plain-http target that is not localhost (inherited transport rule)", async () => {
    await expect(run(server(), { target: "http://app.example.test" })).rejects.toThrow(/https/);
  });
});
