import { describe, expect, it } from "vitest";
import { ConfigError, handleChat } from "@/lib/chat/handler";
import { DOOR_Q, OTHER_SESSION, USER, type DepsOverrides, doorCodeModel, fakeEmbedder, hangingModel, makeAdmin, makeDeps, makeUserClient, post, rawModel, throwingModel } from "./chat-fixtures";
import { GENERIC_ERROR, ABSTENTION_OPENING } from "@/lib/rag/strings";
import { clearNameMaskCache } from "@/lib/rag/masks";
import { beforeEach } from "vitest";

beforeEach(() => clearNameMaskCache());
const body = (r: Response) => r.json() as Promise<Record<string, unknown>>;
const calls = (admin: ReturnType<typeof makeAdmin>, name: string) => admin.rpc.mock.calls.filter(([n]) => n === name);

describe("authentication and authorization", () => {
  it("returns 401 JSON with no content when unauthenticated, before reading the body or touching anything", async () => {
    const denied = Response.json({ error: "unauthorized" }, { status: 401 });
    const { deps, admin, user } = makeDeps({ authenticate: async () => ({ error: denied }) });
    const res = await handleChat(post({ question: DOOR_Q }), deps);
    expect(res.status).toBe(401);
    expect(await body(res)).toEqual({ error: "unauthorized" });
    expect(admin.rpc).not.toHaveBeenCalled();
    expect(user.rpc).not.toHaveBeenCalled();
  });
  it("takes the user id only from authentication, never from the request", async () => {
    const { deps, admin } = makeDeps();
    const res = await handleChat(post({ question: DOOR_Q }), deps);
    expect(res.status).toBe(200);
    expect(calls(admin, "start_turn")[0][1]).toMatchObject({ p_user_id: USER.id });
    expect((calls(admin, "finish_turn")[0][1] as { payload: { user_id: string } }).payload.user_id).toBe(USER.id);
    // a body that tries to name another user is rejected outright, and nothing is persisted
    const evil = makeDeps();
    const r2 = await handleChat(post({ question: "hi", user_id: "99999999-9999-4999-8999-999999999999" }), evil.deps);
    expect(r2.status).toBe(400);
    expect(evil.admin.rpc).not.toHaveBeenCalled();
  });
});

describe("request validation", () => {
  const status = async (req: Request) => { const d = makeDeps(); return { res: await handleChat(req, d.deps), d }; };
  it("rejects non-JSON content types (415), invalid JSON (400), bad shapes (400) and oversize bodies (413)", async () => {
    expect((await status(new Request("http://x/api/chat", { method: "POST", headers: { "Content-Type": "text/plain" }, body: "{}" }))).res.status).toBe(415);
    expect((await status(new Request("http://x/api/chat", { method: "POST", body: "{}" }))).res.status).toBe(415);
    expect((await status(post("{not json"))).res.status).toBe(400);
    expect((await status(post({ question: "" }))).res.status).toBe(400);
    expect((await status(post({ question: "x".repeat(2001) }))).res.status).toBe(400);
    expect((await status(post({ question: 5 }))).res.status).toBe(400);
    expect((await status(post({ question: "q", session_id: "nope" }))).res.status).toBe(400);
    expect((await status(post([]))).res.status).toBe(400);
    expect((await status(post({ question: "x".repeat(20_000) }))).res.status).toBe(413);
    expect((await status(post({ question: "q" }, { "Content-Length": "999999" }))).res.status).toBe(413);
  });
  it("accepts exactly 2000 characters", async () => {
    const { res } = await status(post({ question: "a".repeat(2000) }));
    expect(res.status).toBe(200);
  });
  it("rejects forged assistant fields and persists nothing", async () => {
    for (const extra of [{ role: "assistant" }, { content: "forged answer" }, { status: "answered" }, { citations: [{ section_id: "x" }] }, { answer: {} }]) {
      const { res, d } = await status(post({ question: DOOR_Q, ...extra }));
      expect(res.status, JSON.stringify(extra)).toBe(400);
      expect(d.admin.rpc).not.toHaveBeenCalled();
    }
  });
  it("validation errors echo field paths but never the submitted values", async () => {
    const { res } = await status(post({ question: DOOR_Q, secret_field: "TOP-SECRET-VALUE-123" }));
    expect(JSON.stringify(await body(res))).not.toContain("TOP-SECRET-VALUE-123");
  });
});

describe("rate limiting", () => {
  it("returns 429 with Retry-After and the fixed message, before any persistence or model call", async () => {
    const { deps, admin, user } = makeDeps({ admin: makeAdmin({ rateLimits: [{ allowed: true, retry_after: 1 }, { allowed: false, retry_after: 42 }, { allowed: true, retry_after: 1 }] }) });
    const res = await handleChat(post({ question: DOOR_Q }), deps);
    expect(res.status).toBe(429);
    expect(res.headers.get("Retry-After")).toBe("42");
    expect(await body(res)).toMatchObject({ error: "rate_limited", message: "Too many requests. Try again in 42 seconds.", retry_after: 42 });
    expect(calls(admin, "start_turn")).toHaveLength(0);
    expect(user.rpc).not.toHaveBeenCalled();
  });
  it("applies the global cost backstop", async () => {
    const { deps } = makeDeps({ admin: makeAdmin({ rateLimits: [{ allowed: true, retry_after: 1 }, { allowed: true, retry_after: 1 }, { allowed: false, retry_after: 900 }] }) });
    const res = await handleChat(post({ question: DOOR_Q }), deps);
    expect([res.status, res.headers.get("Retry-After")]).toEqual([429, "900"]);
  });
  it("fails closed (503) when the limiter is unavailable", async () => {
    const { deps, admin } = makeDeps({ admin: makeAdmin({ rateLimitError: true }) });
    const res = await handleChat(post({ question: DOOR_Q }), deps);
    expect(res.status).toBe(503);
    expect(calls(admin, "start_turn")).toHaveLength(0);
  });
});

describe("session ownership and duplicate-turn protection", () => {
  it("returns 404 for a session the caller does not own (indistinguishable from a missing one) and persists nothing", async () => {
    const { deps, admin } = makeDeps({ user: makeUserClient({ sessionOwned: false }) });
    const res = await handleChat(post({ question: DOOR_Q, session_id: OTHER_SESSION }), deps);
    expect(res.status).toBe(404);
    expect(await body(res)).toMatchObject({ error: "session_not_found" });
    expect(calls(admin, "start_turn")).toHaveLength(0);
  });
  it("maps a start_turn ownership failure (P0002, e.g. a race) to 404", async () => {
    const { deps } = makeDeps({ admin: makeAdmin({ startTurnError: { code: "P0002", message: "session_not_found" } }) });
    const res = await handleChat(post({ question: DOOR_Q, session_id: OTHER_SESSION }), deps);
    expect(res.status).toBe(404);
  });
  it("passes the session id through to start_turn when the caller owns it", async () => {
    const { deps, admin } = makeDeps();
    const res = await handleChat(post({ question: DOOR_Q, session_id: OTHER_SESSION }), deps);
    expect(res.status).toBe(200);
    expect(calls(admin, "start_turn")[0][1]).toMatchObject({ p_session_id: OTHER_SESSION });
  });
  it("returns 409 while the previous turn in the session is still pending, and persists nothing", async () => {
    const recent = { role: "user", created_at: new Date(Date.now() - 5_000).toISOString() };
    const { deps, admin } = makeDeps({ user: makeUserClient({ lastMessage: recent }) });
    const res = await handleChat(post({ question: DOOR_Q, session_id: OTHER_SESSION }), deps);
    expect(res.status).toBe(409);
    expect(await body(res)).toMatchObject({ error: "turn_in_progress" });
    expect(calls(admin, "start_turn")).toHaveLength(0);
  });
  it("allows a retry once the session's last message is an assistant message, or an orphaned user message has expired", async () => {
    for (const last of [{ role: "assistant", created_at: new Date().toISOString() }, { role: "user", created_at: new Date(Date.now() - 200_000).toISOString() }, null]) {
      const { deps } = makeDeps({ user: makeUserClient({ lastMessage: last }) });
      expect((await handleChat(post({ question: DOOR_Q, session_id: OTHER_SESSION }), deps)).status, JSON.stringify(last)).toBe(200);
    }
  });
  it("a new conversation (no session id) skips the ownership lookup", async () => {
    const { deps, user } = makeDeps();
    await handleChat(post({ question: DOOR_Q }), deps);
    expect(user.from.mock.calls.some(([t]) => t === "chat_sessions")).toBe(false);
  });
});

describe("complete pipeline and persistence", () => {
  it("persists user and assistant turns through start_turn and finish_turn and returns the verified answer", async () => {
    const { deps, admin, logs } = makeDeps();
    const res = await handleChat(post({ question: `  ${DOOR_Q}  ` }), deps);
    expect(res.status).toBe(200);
    const out = await body(res);
    expect(out).toMatchObject({ session_id: "sess-1", user_message_id: "umsg-1", message: { id: "amsg-1", role: "assistant", status: "answered" } });
    const msg = out.message as { content: string; answer: { status: string }; citations: { section_key: string; kind: string; ordinal: number }[] };
    expect(msg.content).toContain("Door codes are never sent earlier than 12:00 PM");
    expect(msg.citations).toEqual([expect.objectContaining({ section_key: "SOP01#3", kind: "claim", ordinal: 1 })]);
    expect(calls(admin, "start_turn")[0][1]).toEqual({ p_user_id: USER.id, p_session_id: null, p_question: DOOR_Q });   // trimmed
    const fp = (calls(admin, "finish_turn")[0][1] as { payload: Record<string, unknown> }).payload;
    expect(fp).toMatchObject({ user_id: USER.id, session_id: "sess-1", user_message_id: "umsg-1", status: "answered" });
    expect((fp.llm_calls as { purpose: string }[]).map((c) => c.purpose)).toEqual(["embedding", "answer", "entailment"]);
    // call order: rate limit x3, start_turn, finish_turn
    expect(admin.rpc.mock.calls.map(([n]) => n)).toEqual(["rate_limit_hit", "rate_limit_hit", "rate_limit_hit", "start_turn", "finish_turn"]);
    expect(logs.find((l) => l.event === "chat.turn")?.data).toMatchObject({ status: "answered", user_id: USER.id });
    expect(JSON.stringify(logs)).not.toContain(DOOR_Q);                      // questions are never logged
  });
  it("never uses the secret-key client for table reads, only for rate limiting, start_turn and finish_turn", async () => {
    const { deps, admin } = makeDeps();
    await handleChat(post({ question: DOOR_Q }), deps);
    expect(admin.from).not.toHaveBeenCalled();
    expect(new Set(admin.rpc.mock.calls.map(([n]) => n))).toEqual(new Set(["rate_limit_hit", "start_turn", "finish_turn"]));
  });
  it("low-confidence abstention: 200 with status not_covered, the fixed opening, no model call, no citations", async () => {
    const model = doorCodeModel();
    const { deps, admin } = makeDeps({ user: makeUserClient({ cosine: 0.05, lexCov: 0.2 }), model });
    const res = await handleChat(post({ question: "What is the capital of France?" }), deps);
    expect(res.status).toBe(200);
    const out = (await body(res)).message as { status: string; content: string; citations: unknown[] };
    expect(out).toMatchObject({ status: "not_covered", content: ABSTENTION_OPENING, citations: [] });
    expect(model.generate).not.toHaveBeenCalled();
    expect((calls(admin, "finish_turn")[0][1] as { payload: { llm_calls: unknown[] } }).payload.llm_calls).toHaveLength(1);
  });
});

describe("failures are persisted as errors and never exposed", () => {
  const SENTINELS = ["SECRET-PROVIDER-DETAIL", "stack", "at Object", "sk-", "OPENAI"];
  const scenarios: [string, DepsOverrides, number][] = [
    ["generation: provider exception", { model: throwingModel() }, 502],
    ["generation: malformed JSON", { model: rawModel("{not json") }, 502],
    ["generation: provider timeout", { model: hangingModel(), limits: { answerTimeoutMs: 30, deadlineMs: 5000 } }, 504],
    ["embedding failure", { embedder: fakeEmbedder(async () => { throw new Error("SECRET-PROVIDER-DETAIL"); }) }, 502],
    ["embedding timeout", { embedder: fakeEmbedder(() => new Promise(() => {})), limits: { embedTimeoutMs: 30, deadlineMs: 5000 } }, 504],
    ["retrieval failure", { user: makeUserClient({ hybridError: true }) }, 502],
    ["overall deadline", { embedder: { model: "stuck", embed: () => new Promise<number[][]>(() => {}) }, limits: { deadlineMs: 50, embedTimeoutMs: 60_000 } }, 504],
  ];
  for (const [name, over, expected] of scenarios) {
    it(`${name}: HTTP ${expected}, status 'error' persisted with the fixed string, nothing leaked`, async () => {
      const { deps, admin } = makeDeps(over);
      const res = await handleChat(post({ question: DOOR_Q }), deps);
      expect(res.status).toBe(expected);
      const b = await body(res);
      expect(b).toMatchObject({ error: expected === 504 ? "timeout" : "upstream_error", message: GENERIC_ERROR, session_id: "sess-1", user_message_id: "umsg-1", assistant_message_id: "amsg-1" });
      for (const sentinel of SENTINELS) expect(JSON.stringify(b)).not.toContain(sentinel);
      const fp = (calls(admin, "finish_turn")[0][1] as { payload: { status: string; content: string; answer: unknown; citations: unknown[] } }).payload;
      expect(fp).toMatchObject({ status: "error", content: GENERIC_ERROR, answer: null, citations: [] });     // an error, never a not_covered answer
    });
  }
  it("a stuck dependency is HTTP 504 with the same fixed body every time, whichever timeout wins the tie (deadline vs embedding box)", async () => {
    const outcomes = new Set<string>();
    for (let i = 0; i < 25; i++) {
      const { deps, admin } = makeDeps({ embedder: { model: "stuck", embed: () => new Promise<number[][]>(() => {}) }, limits: { deadlineMs: 40, embedTimeoutMs: 60_000 } });
      const res = await handleChat(post({ question: DOOR_Q }), deps);
      expect(res.status).toBe(504);
      const b = await body(res);
      expect(b).toMatchObject({ error: "timeout", message: GENERIC_ERROR });
      expect((calls(admin, "finish_turn")[0][1] as { payload: { status: string } }).payload.status).toBe("error");
      outcomes.add(JSON.stringify([res.status, b.error, b.message]));
    }
    expect(outcomes.size).toBe(1);
  });
  it("a pipeline that throws unexpectedly is still closed out with an error turn", async () => {
    const badEmbedder = { model: "x", embed: () => { throw new Error("SECRET-PROVIDER-DETAIL sync throw"); } };
    const { deps, admin } = makeDeps({ embedder: badEmbedder as never });
    const res = await handleChat(post({ question: DOOR_Q }), deps);
    expect(res.status).toBe(502);
    expect((calls(admin, "finish_turn")[0][1] as { payload: { status: string } }).payload.status).toBe("error");
  });
  it("finish_turn failure: 500 with a safe body, no retry, the session ids returned", async () => {
    const { deps, admin } = makeDeps({ admin: makeAdmin({ finishTurnError: { message: "SECRET-PROVIDER-DETAIL violates foreign key" } }) });
    const res = await handleChat(post({ question: DOOR_Q }), deps);
    expect(res.status).toBe(500);
    expect(calls(admin, "finish_turn")).toHaveLength(1);
    const b = await body(res);
    expect(b).toMatchObject({ error: "internal_error", message: GENERIC_ERROR, session_id: "sess-1", user_message_id: "umsg-1" });
    for (const sentinel of SENTINELS) expect(JSON.stringify(b)).not.toContain(sentinel);
  });
  it("start_turn failure: 500, the pipeline never runs", async () => {
    const model = doorCodeModel();
    const { deps } = makeDeps({ admin: makeAdmin({ startTurnError: { message: "SECRET-PROVIDER-DETAIL connection refused" } }), model });
    const res = await handleChat(post({ question: DOOR_Q }), deps);
    expect(res.status).toBe(500);
    expect(model.generate).not.toHaveBeenCalled();
    expect(JSON.stringify(await body(res))).not.toContain("SECRET-PROVIDER-DETAIL");
  });
  it("missing configuration returns 503 before anything is persisted", async () => {
    const { deps, admin } = makeDeps();
    deps.model = () => { throw new ConfigError("chat model is not configured"); };
    const res = await handleChat(post({ question: DOOR_Q }), deps);
    expect(res.status).toBe(503);
    expect(admin.rpc).not.toHaveBeenCalled();
  });
  it("session lookup failure is a safe 500 and persists nothing", async () => {
    const { deps, admin } = makeDeps({ user: makeUserClient({ sessionLookupError: true }) });
    const res = await handleChat(post({ question: DOOR_Q, session_id: OTHER_SESSION }), deps);
    expect(res.status).toBe(500);
    expect(calls(admin, "start_turn")).toHaveLength(0);
  });
});
