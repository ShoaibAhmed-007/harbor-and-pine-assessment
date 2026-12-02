// LOCAL VERIFICATION ONLY. Stands in for Supabase Auth + the Supabase REST gateway and for OpenAI so the real app can be
// exercised end to end in a browser against the local Postgres/PostgREST stack (scripts/local-stack.sh). Nothing here is
// used in production and none of it verifies real Supabase Auth or real OpenAI behavior (both remain BLOCKED).
//   :54500  /auth/v1/*  mock password sign-in, session refresh, user, logout; /rest/v1/* -> PostgREST (adds the role JWT)
//   :54501  /v1/embeddings, /v1/chat/completions  deterministic fakes. Chat replies are SCRIPTED per question; the app's real
//           verifier still checks every quote, number and handle, so a bad script is dropped exactly as a bad model would be.
import http from "node:http";
import { createHash, createHmac } from "node:crypto";

const SECRET = process.env.TEST_JWT_SECRET ?? "local-test-jwt-secret-0123456789abcdef-xyz";
const POSTGREST = new URL(process.env.POSTGREST_URL ?? "http://127.0.0.1:3002");
const USERS = {
  "demo-a@example.test": { id: process.env.TEST_USER_A_ID ?? "11111111-1111-4111-8111-111111111111", password: "demo-pass-a" },
  "demo-b@example.test": { id: process.env.TEST_USER_B_ID ?? "22222222-2222-4222-8222-222222222222", password: "demo-pass-b" },
};
const b64 = (x) => Buffer.from(x).toString("base64url");
const jwt = (payload) => { const h = b64(JSON.stringify({ alg: "HS256", typ: "JWT" })), p = b64(JSON.stringify(payload));
  return `${h}.${p}.${createHmac("sha256", SECRET).update(`${h}.${p}`).digest("base64url")}`; };
const now = () => Math.floor(Date.now() / 1000);
const roleJwt = (role) => jwt({ role, exp: now() + 3600 });
function verify(token) {
  const [h, p, s] = (token ?? "").split(".");
  if (!s || createHmac("sha256", SECRET).update(`${h}.${p}`).digest("base64url") !== s) return null;
  const body = JSON.parse(Buffer.from(p, "base64url").toString());
  return body.exp > now() ? body : null;
}
const userObj = (email, id) => ({ id, aud: "authenticated", role: "authenticated", email, email_confirmed_at: "2026-01-01T00:00:00Z", app_metadata: {}, user_metadata: {}, created_at: "2026-01-01T00:00:00Z" });
const session = (email, id) => { const exp = now() + 3600;
  return { access_token: jwt({ sub: id, role: "authenticated", aud: "authenticated", email, exp, iat: now(), session_id: id }), token_type: "bearer", expires_in: 3600, expires_at: exp, refresh_token: b64(`${email}:${Date.now()}`), user: userObj(email, id) }; };
const readBody = (req) => new Promise((res) => { const c = []; req.on("data", (d) => c.push(d)); req.on("end", () => res(Buffer.concat(c))); });
const cors = (req, res) => { res.setHeader("Access-Control-Allow-Origin", req.headers.origin ?? "*"); res.setHeader("Access-Control-Allow-Credentials", "true");
  res.setHeader("Access-Control-Allow-Headers", req.headers["access-control-request-headers"] ?? "*"); res.setHeader("Access-Control-Allow-Methods", "GET,POST,PATCH,DELETE,OPTIONS"); };
const json = (res, status, obj) => { res.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(obj)); };

http.createServer(async (req, res) => {
  cors(req, res);
  if (req.method === "OPTIONS") return res.writeHead(204).end();
  const url = new URL(req.url, "http://x");
  if (url.pathname === "/auth/v1/token") {
    const body = JSON.parse((await readBody(req)).toString() || "{}");
    if (url.searchParams.get("grant_type") === "password") {
      const u = USERS[body.email];
      return u && u.password === body.password ? json(res, 200, session(body.email, u.id)) : json(res, 400, { error: "invalid_grant", error_description: "Invalid login credentials" });
    }
    if (url.searchParams.get("grant_type") === "refresh_token") {
      const email = Buffer.from(body.refresh_token ?? "", "base64url").toString().split(":")[0];
      return USERS[email] ? json(res, 200, session(email, USERS[email].id)) : json(res, 400, { error: "invalid_grant" });
    }
  }
  if (url.pathname === "/auth/v1/user") {
    const claims = verify((req.headers.authorization ?? "").replace(/^Bearer /i, ""));
    return claims?.sub ? json(res, 200, userObj(claims.email, claims.sub)) : json(res, 401, { error: "invalid JWT" });
  }
  if (url.pathname === "/auth/v1/logout") return res.writeHead(204).end();
  if (url.pathname.startsWith("/rest/v1")) {
    const headers = { ...req.headers, host: POSTGREST.host };
    const apikey = String(req.headers.apikey ?? "");
    if (!headers.authorization || /^Bearer sb_/.test(String(headers.authorization))) {
      headers.authorization = `Bearer ${apikey.startsWith("sb_secret_") ? roleJwt("service_role") : roleJwt("anon")}`;   // the gateway's key-to-role mapping
    }
    delete headers["content-length"];
    const body = await readBody(req);
    const up = http.request({ host: POSTGREST.hostname, port: POSTGREST.port, path: url.pathname.slice("/rest/v1".length) + url.search, method: req.method, headers: { ...headers, "content-length": body.length } },
      (r) => { const h = { ...r.headers }; res.writeHead(r.statusCode, h); r.pipe(res); });
    up.on("error", () => json(res, 502, { message: "postgrest unreachable" }));
    return up.end(body);
  }
  json(res, 404, { message: "not found" });
}).listen(54500, () => console.log("mock supabase :54500"));

// ---------- fake OpenAI ----------
const fakeEmbedding = (t, dims = 1536) => { const v = []; let seed = createHash("sha256").update(t).digest();
  while (v.length < dims) { for (const byte of seed) if (v.length < dims) v.push(byte / 255 - 0.5); seed = createHash("sha256").update(seed).digest(); }
  const n = Math.hypot(...v); return v.map((x) => x / n); };
const H = (prompt, key) => new RegExp(`handle='(S\\d+)' key='${key.replace("#", "#")}'`).exec(prompt)?.[1];
const claim = (id, handle, text, frags, extra = {}) => ({ id, ask_id: "a1", kind: "fact", text, handle, quote_fragments: frags, actor: null, template_id: null, ...extra });
const EARLY = ["Option | New check-in time | Fee | Conditions", "| Standard early check-in | 1:00 PM | **$35** | Property empty the night before **or** cleaner confirms it will be ready by 12:30 PM |"];
const LATE = ["Option | New check-out | Fee | Conditions", "| Extended late check-out | 3:00 PM | **$75** | No guest arriving that day **and** Guest Experience Lead approves |"];
const EV = ["Problem | What to do", "| Guest asks about EV charging | Not covered by this SOP – check with the Operations Manager before answering. |"];
const empty = { asks: [], asker_role_claim: false, claims: [], relationships: [], not_covered: [] };

function script(question, prompt) {
  const q = question.toLowerCase(), ask = [{ id: "a1", question_span: question.trim() }], out = { ...empty, asks: ask };
  const need = (...keys) => keys.map((k) => H(prompt, k) ?? "S99");   // a missing section becomes a fabricated handle the verifier drops
  if (/break the model/.test(q)) return { http: 500 };
  if (/nightly rate/.test(q) && /door code/.test(q)) { const [s] = need("SOP01#3");
    return { ...out, asks: [{ id: "a1", question_span: "door code" }, { id: "a2", question_span: "nightly rate for The Harbor Loft" }],
      claims: [claim("c1", s, "Door codes are never sent earlier than 12:00 PM on the arrival day.", ["Never send door codes earlier than 12:00 PM on the arrival day"])],
      not_covered: [{ ask_id: "a2", reason: "absent", handle: null, quote_fragments: null }] }; }
  if (/door code/.test(q)) { const [s] = need("SOP01#3"); return { ...out, claims: [claim("c1", s, "Door codes are never sent earlier than 12:00 PM on the arrival day.", ["Never send door codes earlier than 12:00 PM on the arrival day"])] }; }
  if (/early check-in/.test(q)) { const [s] = need("SOP02#4.1"); return { ...out, claims: [claim("c1", s, "Standard early check-in costs $35 and starts at 1:00 PM.", EARLY)] }; }
  if (/cancel/.test(q)) { const [a, b] = need("SOP05#3", "SOP07#3");
    return { ...out, relationships: [{ ask_id: "a1", type: "contradiction", sources: [{ handle: a, quote_fragments: ["the Guest Experience Lead decides whether to cancel the booking"] }, { handle: b, quote_fragments: ["only the Operations Manager can cancel"] }] }] }; }
  if (/3:00|approve/.test(q)) { const [s] = need("SOP02#5.1"); return { ...out, asker_role_claim: /i am|i'm/.test(q), claims: [claim("c1", s, "A 3:00 PM late check-out costs $75 and needs approval.", LATE, { kind: "authority", actor: "Guest Experience Lead" })] }; }
  if (/deposit hold|template/.test(q)) { const [s] = need("SOP05#3"); return { ...out, claims: [claim("c1", s, "Send template D1 when the deposit hold fails.", ["> Hi {first name}, we tried to place the refundable ${amount} security deposit hold for your stay"], { kind: "template", template_id: "D1" })] }; }
  if (/ev charging/.test(q)) { const [s] = need("SOP03#4"); return { ...out, not_covered: [{ ask_id: "a1", reason: "sop_says_not_covered", handle: s, quote_fragments: EV }] }; }
  return { ...out, not_covered: [{ ask_id: "a1", reason: "absent", handle: null, quote_fragments: null }] };
}

http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://x");
  const body = JSON.parse((await readBody(req)).toString() || "{}");
  if (url.pathname === "/v1/embeddings") {
    const inputs = Array.isArray(body.input) ? body.input : [body.input];
    return json(res, 200, { data: inputs.map((t, index) => ({ index, embedding: fakeEmbedding(t) })), usage: { prompt_tokens: 5, total_tokens: 5 } });
  }
  if (url.pathname === "/v1/chat/completions") {
    const user = body.messages?.find((m) => m.role === "user")?.content ?? "";
    // Entailment (A8 stage 2) requests: approve every claim and relationship, scripted; the answer scripts below decide what is cited.
    if (/strict verifier for an SOP assistant/.test(body.messages?.find((m) => m.role === "system")?.content ?? "")) {
      const input = JSON.parse(user);
      const verdicts = { claims: input.claims.map((c) => ({ id: c.id, verdict: "supported", answers_ask: true, reason: "scripted" })),
        relationships: input.relationships.map((r) => ({ id: r.id, type_ok: true })) };
      return json(res, 200, { choices: [{ message: { content: JSON.stringify(verdicts), refusal: null }, finish_reason: "stop" }], usage: { prompt_tokens: 300, completion_tokens: 40 } });
    }
    // Query rewrite requests (A6 step 1): return the latest question unchanged (a standalone query), scripted.
    if (/rewrite the latest question of a conversation/.test(body.messages?.find((m) => m.role === "system")?.content ?? "")) {
      const latest = JSON.parse(user).latest_question ?? "";
      return json(res, 200, { choices: [{ message: { content: JSON.stringify({ standalone_query: latest }), refusal: null }, finish_reason: "stop" }], usage: { prompt_tokens: 200, completion_tokens: 20 } });
    }
    const question = /<employee_question>([\s\S]*?)<\/employee_question>/.exec(user)?.[1] ?? "";
    if (/slow answer/i.test(question)) await new Promise((r) => setTimeout(r, 6000));
    const r = script(question, user);
    if (r.http) return json(res, r.http, { error: { message: "scripted failure" } });
    return json(res, 200, { choices: [{ message: { content: JSON.stringify(r), refusal: null }, finish_reason: "stop" }], usage: { prompt_tokens: 900, completion_tokens: 120 } });
  }
  json(res, 404, {});
}).listen(54501, () => console.log("fake openai :54501"));
