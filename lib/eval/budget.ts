import type { Embedder } from "@/lib/ingest/embed";
import type { ChatModel, ModelRequest } from "@/lib/rag/generate";
import { modelOutputJsonSchema } from "@/lib/rag/schema";
import type { VerifierModel, VerifierRequest } from "@/lib/rag/verifier";
import { APPROVED_PLAN, EXTRA_PHASES, isMainPhase, type Phase } from "./plan";
import type { CallKind, Ledger } from "./ledger";
import { EVAL_EMBED_BATCH } from "./embedder";

// Executable hard stops for a real evaluation. Every provider call (chat, verifier entailment, rewrite, Tier 2 calls, embeddings) goes
// through a wrapper that, BEFORE the call is made:
//   1. refuses if the guard has already tripped (every later call is refused too);
//   2. refuses a model call that would exceed the model-call limit of the schedule (702 for the approved phases), or the per-question-run
//      limit (8), or the embedding-request limit;
//   3. refuses a call whose WORST-CASE reservation would push cumulative tokens or spend over the caps;
//   4. writes the call and its reservation to the ledger (so a crash mid-call is still counted).
// After the call the reservation is replaced by the provider-reported usage (an estimate where the provider reports none; embeddings
// report none through the embedder interface). A failed call keeps its full reservation as spent (billing unknown).
//
// What the spend figure is: an APPLICATION-SIDE ESTIMATE computed from the prices the operator configured (this code contains no
// prices) and the tokens the application can see. It is not provider billing; tokenizer differences, caching and tiers can differ.
export class BudgetStopError extends Error {
  constructor(readonly reason: string) { super(`evaluation stopped by a hard limit: ${reason}`); this.name = "BudgetStopError"; }
}

export interface Prices { chatIn: number; chatOut: number; verifierIn: number; verifierOut: number; embedIn: number }   // USD per million tokens
export interface Caps { maxTokens: number; maxUsd: number }

// Conservative input estimate: 3 characters per token plus a fixed allowance. The reservation is an upper bound on what the call can cost.
export const estimateInputTokens = (chars: number) => Math.ceil(chars / 3) + 256;
const CHAT_SCHEMA_CHARS = JSON.stringify(modelOutputJsonSchema()).length;
const usd = (inTok: number, outTok: number, pIn: number, pOut: number) => (inTok * pIn + outTok * pOut) / 1_000_000;

export interface GuardOptions { ledger: Ledger; phase: Phase; prices: Prices; caps: Caps; perRunLimit?: number }

export class BudgetGuard {
  private readonly phase: Phase;
  private readonly main: boolean;
  private modelCallLimit: number;            // calls still allowed in this phase's bucket (702 pool for approved phases)
  private embeddingLimit: number;
  private tokens: number; private spend: number;
  private calls = 0; private embeds = 0;     // this invocation
  private runCalls = 0; private inRun = false;
  private _tripped: string | null = null;
  readonly perRunLimit: number;
  readonly prices: Prices; readonly caps: Caps;

  constructor(private readonly o: GuardOptions) {
    this.phase = o.phase; this.main = isMainPhase(o.phase); this.prices = o.prices; this.caps = o.caps;
    this.perRunLimit = o.perRunLimit ?? APPROVED_PLAN.maxModelCallsPerRun;
    const s = o.ledger.state();
    this.tokens = s.tokens; this.spend = s.usd;
    this.modelCallLimit = this.main ? APPROVED_PLAN.totalModelCalls - s.mainModelCalls : EXTRA_PHASES[o.phase as keyof typeof EXTRA_PHASES].modelCalls - (s.extraModelCalls[o.phase] ?? 0);
    this.embeddingLimit = this.main ? APPROVED_PLAN.totalEmbeddingRequests - s.mainEmbeddingRequests : EXTRA_PHASES[o.phase as keyof typeof EXTRA_PHASES].embeddingRequests - (s.extraEmbeddingRequests[o.phase] ?? 0);
  }

  get tripped(): string | null { return this._tripped; }
  get usage() { return { modelCalls: this.calls, embeddingRequests: this.embeds, tokens: this.tokens, usd: this.spend, remainingModelCalls: this.modelCallLimit - this.calls }; }

  private trip(reason: string): never { this._tripped ??= reason; throw new BudgetStopError(this._tripped); }

  beginRun(caseId: string, runIndex: number) {
    if (this._tripped) throw new BudgetStopError(this._tripped);
    this.o.ledger.runStart(this.phase, caseId, runIndex);
    this.runCalls = 0; this.inRun = true;
  }
  endRun() { this.inRun = false; }

  // Reserve, write to the ledger, return a closer. Throws BudgetStopError (and trips the guard) if any limit would be exceeded.
  private reserve(kind: CallKind, inTok: number, outTok: number, pIn: number, pOut: number): (actual: { tokens: number; usd: number; estimated: boolean } | null) => void {
    if (this._tripped) throw new BudgetStopError(this._tripped);
    const isEmbed = kind === "embedding";
    if (isEmbed) {
      if (this.embeds + 1 > this.embeddingLimit) this.trip(`embedding request limit reached (${this.embeds} made, ${this.embeddingLimit} allowed)`);
    } else {
      if (this.calls + 1 > this.modelCallLimit) this.trip(`model-call limit reached (${this.calls} made, ${this.modelCallLimit} allowed${this.main ? `, of ${APPROVED_PLAN.totalModelCalls} in total` : ""})`);
      if (this.inRun && this.runCalls + 1 > this.perRunLimit) this.trip(`per-question-run limit reached (${this.perRunLimit} model calls in one question-run)`);
    }
    const tokens = inTok + outTok, cost = usd(inTok, outTok, pIn, pOut);
    if (this.tokens + tokens > this.caps.maxTokens) this.trip(`token cap would be exceeded (${this.tokens} used + ${tokens} reserved > ${this.caps.maxTokens})`);
    if (this.spend + cost > this.caps.maxUsd) this.trip(`spend cap would be exceeded (estimated ${(this.spend + cost).toFixed(4)} > ${this.caps.maxUsd})`);
    const id = this.o.ledger.callStart(this.phase, kind, tokens, cost);
    if (isEmbed) this.embeds++; else { this.calls++; if (this.inRun) this.runCalls++; }
    this.tokens += tokens; this.spend += cost;                     // the reservation counts until it is replaced by actual usage
    return (actual) => {
      const t = actual ? actual.tokens : tokens, c = actual ? actual.usd : cost;
      this.tokens += t - tokens; this.spend += c - cost;
      this.o.ledger.callEnd(id, t, c, actual ? actual.estimated : true);
    };
  }

  wrapChat(m: ChatModel): ChatModel {
    return { model: m.model, generate: async (req: ModelRequest) => {
      const close = this.reserve("chat", estimateInputTokens(req.system.length + req.user.length + CHAT_SCHEMA_CHARS), req.maxOutputTokens, this.prices.chatIn, this.prices.chatOut);
      try {
        const r = await m.generate(req);
        const known = r.promptTokens !== null && r.completionTokens !== null;
        close(known ? { tokens: r.promptTokens! + r.completionTokens!, usd: usd(r.promptTokens!, r.completionTokens!, this.prices.chatIn, this.prices.chatOut), estimated: false } : null);
        return r;
      } catch (e) { close(null); throw e; }
    } };
  }

  wrapVerifier(m: VerifierModel): VerifierModel {
    return { model: m.model, call: async (req: VerifierRequest) => {
      const kind: CallKind = req.schemaName === "standalone_query" ? "rewrite" : "verifier";
      const close = this.reserve(kind, estimateInputTokens(req.system.length + req.user.length + JSON.stringify(req.schema).length), req.maxOutputTokens, this.prices.verifierIn, this.prices.verifierOut);
      try {
        const r = await m.call(req);
        const known = r.promptTokens !== null && r.completionTokens !== null;
        close(known ? { tokens: r.promptTokens! + r.completionTokens!, usd: usd(r.promptTokens!, r.completionTokens!, this.prices.verifierIn, this.prices.verifierOut), estimated: false } : null);
        return r;
      } catch (e) { close(null); throw e; }
    } };
  }

  // One reservation (and one count against the embedding cap) per PROVIDER request: the call is split into the same batches the embedder
  // would send, each reserved and made on its own. Together with maxAttempts 1 (lib/eval/embedder.ts) the cap counts real requests.
  wrapEmbedder(e: Embedder, batchSize: number = EVAL_EMBED_BATCH): Embedder {
    return { model: e.model, embed: async (texts: string[]) => {
      const out: number[][] = [];
      for (let i = 0; i < texts.length; i += batchSize) {
        const batch = texts.slice(i, i + batchSize);
        const tokens = Math.ceil(batch.reduce((n, t) => n + t.length, 0) / 3);
        const close = this.reserve("embedding", tokens, 0, this.prices.embedIn, 0);
        try { const r = await e.embed(batch); close({ tokens, usd: usd(tokens, 0, this.prices.embedIn, 0), estimated: true }); out.push(...r); }
        catch (err) { close(null); throw err; }
      }
      return out;
    } };
  }
}
