import { modelOutputJsonSchema, parseModelOutput, type ModelOutput } from "./schema";
import { buildPrompt, type PromptInput } from "./prompt";

// Answer generation behind an injectable interface. Model names come from the environment (OPENAI_CHAT_MODEL); none is
// hard-coded. The OpenAI transport below is exercised only against a fake fetch in unit tests: real API behavior
// (strict structured outputs, token limits, reasoning-model parameter rules) is BLOCKED until credentials exist.

export interface ModelRequest { system: string; user: string; maxOutputTokens: number; timeoutMs: number }
export interface ModelCallResult {
  text: string; promptTokens: number | null; completionTokens: number | null; latencyMs: number;
  finishReason: string | null; refusal: string | null; model: string;
}
export interface ChatModel { model: string; generate(req: ModelRequest): Promise<ModelCallResult> }

export const ANSWER_TIMEOUT_MS = 30_000;          // A10
export const ANSWER_MAX_OUTPUT_TOKENS = 4_000;    // A10 requires a cap on every call; the value is ours (DECISIONS.md)

export interface OpenAiChatOptions {
  apiKey: string; model: string; fetchImpl?: typeof fetch;
  temperature?: number | null;   // default 0 (A12). Pass null for models that reject the parameter.
}

export function openAiChatModel(o: OpenAiChatOptions): ChatModel {
  const doFetch = o.fetchImpl ?? fetch;
  const temperature = o.temperature === undefined ? 0 : o.temperature;
  return {
    model: o.model,
    async generate(req) {
      const started = Date.now();
      const body: Record<string, unknown> = {
        model: o.model,
        messages: [{ role: "system", content: req.system }, { role: "user", content: req.user }],
        response_format: { type: "json_schema", json_schema: { name: "sop_answer", strict: true, schema: modelOutputJsonSchema() } },
        max_completion_tokens: req.maxOutputTokens,
      };
      if (temperature !== null) body.temperature = temperature;
      const res = await doFetch(`${process.env.OPENAI_BASE_URL ?? "https://api.openai.com/v1"}/chat/completions`, {   // OPENAI_BASE_URL: local verification stacks only
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${o.apiKey}` },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(req.timeoutMs),
      });
      // The response body is deliberately not echoed into errors (it can contain prompt text).
      if (!res.ok) throw new Error(`chat completion failed (status ${res.status})`);
      const j = (await res.json()) as {
        choices?: { message?: { content?: string | null; refusal?: string | null }; finish_reason?: string | null }[];
        usage?: { prompt_tokens?: number; completion_tokens?: number };
      };
      const choice = j.choices?.[0];
      return {
        text: choice?.message?.content ?? "", refusal: choice?.message?.refusal ?? null,
        finishReason: choice?.finish_reason ?? null, promptTokens: j.usage?.prompt_tokens ?? null,
        completionTokens: j.usage?.completion_tokens ?? null, latencyMs: Date.now() - started, model: o.model,
      };
    },
  };
}

// OPENAI_CHAT_TEMPERATURE declares the sampling-parameter policy for the ONE configured chat model. It is never inferred from the
// model name (name lists go stale and would silently change behavior for other models) and there is no runtime fallback: a model
// that rejects temperature 0 is found by `npm run model-smoke` and configured explicitly.
//   unset or blank -> 0       (today's behavior; A12 determinism)
//   "0"            -> 0       (explicit)
//   "omit"         -> null    (the parameter is not sent; for models that reject it)
// Anything else is a configuration error. The offending value is not echoed.
export function chatTemperatureFromEnv(env: Record<string, string | undefined> = process.env): 0 | null {
  const raw = env.OPENAI_CHAT_TEMPERATURE;
  if (raw === undefined || raw.trim() === "") return 0;
  const v = raw.trim();
  if (v === "0") return 0;
  if (v === "omit") return null;
  throw new Error('OPENAI_CHAT_TEMPERATURE must be "0" or "omit" (or unset)');
}

// BLOCKED-aware construction: fails loudly when configuration or credentials are missing or invalid.
export function chatModelFromEnv(env: Record<string, string | undefined> = process.env): ChatModel {
  if (!env.OPENAI_API_KEY) throw new Error("OPENAI_API_KEY is not set (BLOCKED: real generation needs credentials)");
  if (!env.OPENAI_CHAT_MODEL) throw new Error("OPENAI_CHAT_MODEL is not set; choose a model that supports strict structured outputs");
  return openAiChatModel({ apiKey: env.OPENAI_API_KEY, model: env.OPENAI_CHAT_MODEL, temperature: chatTemperatureFromEnv(env) });
}

export type GenerationFailure = "transport" | "refusal" | "truncated" | "invalid_output";
export type GenerationResult =
  | { ok: true; output: ModelOutput; call: ModelCallResult }
  | { ok: false; failure: GenerationFailure; detail: string; call: ModelCallResult | null };

// One answer call. Never throws: every failure is a typed result so the pipeline can log it and finalize.
export async function generateAnswer(model: ChatModel, input: PromptInput, opts: { maxOutputTokens?: number; timeoutMs?: number } = {}): Promise<GenerationResult> {
  const { system, user } = buildPrompt(input);
  let call: ModelCallResult;
  try {
    call = await model.generate({ system, user, maxOutputTokens: opts.maxOutputTokens ?? ANSWER_MAX_OUTPUT_TOKENS, timeoutMs: opts.timeoutMs ?? ANSWER_TIMEOUT_MS });
  } catch (e) {
    return { ok: false, failure: "transport", detail: e instanceof Error ? e.message : "request failed", call: null };
  }
  if (call.refusal) return { ok: false, failure: "refusal", detail: "model refused", call };
  if (call.finishReason === "length") return { ok: false, failure: "truncated", detail: "output hit the token limit", call };
  const parsed = parseModelOutput(call.text);
  if (!parsed.ok) return { ok: false, failure: "invalid_output", detail: parsed.error, call };
  return { ok: true, output: parsed.data, call };
}
