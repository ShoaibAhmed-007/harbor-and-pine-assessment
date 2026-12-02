import { afterEach, describe, expect, it, vi } from "vitest";
import { chatModelFromEnv, chatTemperatureFromEnv } from "@/lib/rag/generate";
import { emptyOutput } from "./rag-fixtures";

// OPENAI_CHAT_TEMPERATURE (R1-A): an explicit declaration for the one configured model. No name-based guessing, no runtime fallback.
const KEY = { OPENAI_API_KEY: "sk-TEST-not-real", OPENAI_CHAT_MODEL: "configured-model" };
const okResponse = () => new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(emptyOutput()), refusal: null }, finish_reason: "stop" }], usage: { prompt_tokens: 1, completion_tokens: 1 } }), { status: 200 });
const REQ = { system: "s", user: "u", maxOutputTokens: 10, timeoutMs: 1000 };
afterEach(() => vi.unstubAllGlobals());

async function sentBody(env: Record<string, string | undefined>) {
  const f = vi.fn().mockImplementation(async () => okResponse());
  vi.stubGlobal("fetch", f);
  await chatModelFromEnv(env).generate(REQ);
  expect(f).toHaveBeenCalledTimes(1);
  return JSON.parse(f.mock.calls[0][1].body as string) as Record<string, unknown>;
}

describe("chatTemperatureFromEnv", () => {
  it("unset, empty and whitespace-only keep today's behavior: temperature 0", () => {
    for (const v of [undefined, "", "   "]) expect(chatTemperatureFromEnv({ OPENAI_CHAT_TEMPERATURE: v }), String(v)).toBe(0);
    expect(chatTemperatureFromEnv({})).toBe(0);
  });
  it('"0" is an explicit temperature 0 and "omit" means do not send the parameter (surrounding whitespace tolerated)', () => {
    expect(chatTemperatureFromEnv({ OPENAI_CHAT_TEMPERATURE: "0" })).toBe(0);
    expect(chatTemperatureFromEnv({ OPENAI_CHAT_TEMPERATURE: " 0 " })).toBe(0);
    expect(chatTemperatureFromEnv({ OPENAI_CHAT_TEMPERATURE: "omit" })).toBeNull();
    expect(chatTemperatureFromEnv({ OPENAI_CHAT_TEMPERATURE: " omit\n" })).toBeNull();
  });
  it("anything else fails loudly, names the setting and never echoes the value", () => {
    for (const bad of ["0.0", "0.5", "1", "-1", "OMIT", "Omit", "off", "none", "null", "false", "undefined", "default", "abc", "0,omit", "secret-looking-value"]) {
      let msg = "";
      try { chatTemperatureFromEnv({ OPENAI_CHAT_TEMPERATURE: bad }); } catch (e) { msg = (e as Error).message; }
      expect(msg, bad).toContain("OPENAI_CHAT_TEMPERATURE");
      expect(msg, bad).not.toContain(bad);
    }
  });
});

describe("chatModelFromEnv sends the declared temperature policy", () => {
  it("unset: temperature 0, exactly as before (other models unaffected)", async () => {
    expect((await sentBody(KEY)).temperature).toBe(0);
    expect((await sentBody({ ...KEY, OPENAI_CHAT_MODEL: "some-other-model" })).temperature).toBe(0);
  });
  it('"0": temperature 0', async () => { expect((await sentBody({ ...KEY, OPENAI_CHAT_TEMPERATURE: "0" })).temperature).toBe(0); });
  it('"omit": the temperature key is absent, everything else is unchanged', async () => {
    const body = await sentBody({ ...KEY, OPENAI_CHAT_TEMPERATURE: "omit" });
    expect("temperature" in body).toBe(false);
    expect(body).toMatchObject({ model: "configured-model", max_completion_tokens: 10 });
    expect((body.response_format as { json_schema: { strict: boolean } }).json_schema.strict).toBe(true);
  });
  it("an invalid value fails at construction, before any request is made, and there is no retry-without-temperature fallback", async () => {
    const f = vi.fn().mockImplementation(async () => okResponse());
    vi.stubGlobal("fetch", f);
    expect(() => chatModelFromEnv({ ...KEY, OPENAI_CHAT_TEMPERATURE: "0.7" })).toThrow(/OPENAI_CHAT_TEMPERATURE/);
    expect(f).not.toHaveBeenCalled();
  });
  it("with temperature 0 configured, an HTTP 400 is a plain transport failure: one request, no silent retry without temperature", async () => {
    const f = vi.fn().mockImplementation(async () => new Response("{}", { status: 400 }));
    vi.stubGlobal("fetch", f);
    await expect(chatModelFromEnv(KEY).generate(REQ)).rejects.toThrow(/status 400/);
    expect(f).toHaveBeenCalledTimes(1);
  });
  it("the other required settings still fail first and loudly", () => {
    expect(() => chatModelFromEnv({})).toThrow(/OPENAI_API_KEY is not set/);
    expect(() => chatModelFromEnv({ OPENAI_API_KEY: "k" })).toThrow(/OPENAI_CHAT_MODEL is not set/);
  });
});
