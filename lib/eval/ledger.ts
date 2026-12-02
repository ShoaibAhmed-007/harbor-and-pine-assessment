import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, unlinkSync, writeSync } from "node:fs";
import { createHash } from "node:crypto";
import path from "node:path";
import { APPROVED_PLAN, EXTRA_PHASES, isExtraPhase, isMainPhase, type Phase } from "./plan";

// The evaluation ledger: the durable record that makes the approved schedule enforceable across processes and sessions.
//  - APPEND-ONLY JSON lines, each carrying the sha256 of (previous hash + its own body): editing or reordering any line is detected on
//    open (LedgerCorruptError) and the evaluation refuses to run. (Deleting the TAIL of the file cannot be detected from the file alone;
//    commit the ledger so Git history is the second witness, and the head hash is printed in every report.)
//  - EXCLUSIVE LOCK (<file>.lock, created with O_EXCL): two evaluations cannot run at once. A leftover lock after a crash is NOT removed
//    automatically; the message says so, because the crashed run may still be spending.
//  - Every model call and embedding request is written BEFORE it is made (with its worst-case reservation) and closed after, so a crash
//    in the middle of a call is still counted. Question-runs are written before they start.
//  - There is no command line option or environment variable that changes the ledger path or resets it.
export const DEFAULT_LEDGER_PATH = path.resolve(__dirname, "../../eval/ledger/ledger.jsonl");
const GENESIS = "0".repeat(64);

export type CallKind = "chat" | "verifier" | "rewrite" | "embedding";
export type LedgerBody =
  | { type: "phase_start"; phase: Phase; plannedRuns: number; runsPerCase: number; caseIds: string[]; config: Record<string, string | number | null>; approvedExtra: string | null }
  | { type: "run_start"; phase: Phase; caseId: string; runIndex: number }
  | { type: "call_start"; phase: Phase; callId: number; kind: CallKind; reservedTokens: number; reservedUsd: number }
  | { type: "call_end"; callId: number; tokens: number; usd: number; estimated: boolean }
  | { type: "phase_end"; phase: Phase; status: "complete" | "stopped" | "failed"; reason: string | null };
export type LedgerEntry = LedgerBody & { seq: number; ts: string; prev: string; hash: string };

export class LedgerCorruptError extends Error { constructor(m: string) { super(`evaluation ledger is not trustworthy: ${m}`); this.name = "LedgerCorruptError"; } }
export class LedgerLockedError extends Error {
  constructor(lock: string) { super(`evaluation ledger is locked (${path.basename(lock)} exists): another evaluation is running, or one crashed. It may still be spending: check before removing the lock by hand.`); this.name = "LedgerLockedError"; }
}

export interface LedgerState {
  entries: number; head: string;
  runsByPhase: Partial<Record<Phase, number>>;
  phaseStarts: Partial<Record<Phase, number>>;
  phaseEnds: { phase: Phase; status: string }[];
  mainModelCalls: number; mainEmbeddingRequests: number;
  extraModelCalls: Partial<Record<Phase, number>>; extraEmbeddingRequests: Partial<Record<Phase, number>>;
  tokens: number; usd: number;                      // all phases together, actual where closed, reserved where not
  baselineComplete: boolean; finalStarted: boolean; holdoutConsumed: boolean;
  approvedExtras: Partial<Record<Phase, string>>;
  openCalls: number;
}

const hashOf = (prev: string, body: object) => createHash("sha256").update(`${prev}\n${JSON.stringify(body)}`).digest("hex");

export function replay(entries: LedgerEntry[]): LedgerState {
  const s: LedgerState = { entries: entries.length, head: entries.at(-1)?.hash ?? GENESIS, runsByPhase: {}, phaseStarts: {}, phaseEnds: [], mainModelCalls: 0,
    mainEmbeddingRequests: 0, extraModelCalls: {}, extraEmbeddingRequests: {}, tokens: 0, usd: 0, baselineComplete: false, finalStarted: false, holdoutConsumed: false,
    approvedExtras: {}, openCalls: 0 };
  const calls = new Map<number, { phase: Phase; kind: CallKind; reservedTokens: number; reservedUsd: number; closed: boolean }>();
  for (const e of entries) {
    switch (e.type) {
      case "phase_start":
        s.phaseStarts[e.phase] = (s.phaseStarts[e.phase] ?? 0) + 1;
        if (e.phase === "final") s.finalStarted = true;
        if (e.approvedExtra) s.approvedExtras[e.phase] = e.approvedExtra;
        break;
      case "run_start": {
        s.runsByPhase[e.phase] = (s.runsByPhase[e.phase] ?? 0) + 1;
        // the first holdout question-run of the final phase consumes the holdout: a second attempt is refused even if the first stopped early
        if (e.phase === "final" && /^G(05|10|13|18|21|23|26|28)$/.test(e.caseId)) s.holdoutConsumed = true;
        break;
      }
      case "call_start": {
        calls.set(e.callId, { phase: e.phase, kind: e.kind, reservedTokens: e.reservedTokens, reservedUsd: e.reservedUsd, closed: false });
        break;
      }
      case "call_end": {
        const c = calls.get(e.callId);
        if (c) { c.closed = true; c.reservedTokens = e.tokens; c.reservedUsd = e.usd; }
        break;
      }
      case "phase_end":
        s.phaseEnds.push({ phase: e.phase, status: e.status });
        if (e.phase === "baseline" && e.status === "complete") s.baselineComplete = true;
        break;
    }
  }
  for (const c of calls.values()) {
    s.tokens += c.reservedTokens; s.usd += c.reservedUsd;
    if (!c.closed) s.openCalls++;
    const main = isMainPhase(c.phase);
    if (c.kind === "embedding") { if (main) s.mainEmbeddingRequests++; else s.extraEmbeddingRequests[c.phase] = (s.extraEmbeddingRequests[c.phase] ?? 0) + 1; }
    else if (main) s.mainModelCalls++;
    else s.extraModelCalls[c.phase] = (s.extraModelCalls[c.phase] ?? 0) + 1;
  }
  return s;
}

export function readLedger(file: string): LedgerEntry[] {
  if (!existsSync(file)) return [];
  const lines = readFileSync(file, "utf8").split("\n").filter(Boolean);
  const out: LedgerEntry[] = [];
  let prev = GENESIS;
  lines.forEach((line, i) => {
    let e: LedgerEntry;
    try { e = JSON.parse(line) as LedgerEntry; } catch { throw new LedgerCorruptError(`line ${i + 1} is not JSON`); }
    const { hash, ...rest } = e;
    if (e.seq !== i + 1) throw new LedgerCorruptError(`line ${i + 1} has sequence ${e.seq}`);
    if (e.prev !== prev) throw new LedgerCorruptError(`line ${i + 1} does not follow the previous line`);
    if (hash !== hashOf(prev, { ...rest, prev: undefined })) throw new LedgerCorruptError(`line ${i + 1} was altered`);
    prev = hash; out.push(e);
  });
  return out;
}

export class Ledger {
  private entries: LedgerEntry[];
  private nextCall = 1;
  private closed = false;
  private constructor(readonly file: string, entries: LedgerEntry[], private readonly lockFile: string, private readonly now: () => Date) {
    this.entries = entries;
    this.nextCall = 1 + Math.max(0, ...entries.flatMap((e) => (e.type === "call_start" ? [e.callId] : [])));
  }

  // Locks, then reads and verifies the whole chain. Throws LedgerLockedError / LedgerCorruptError; nothing is written.
  static open(file: string = DEFAULT_LEDGER_PATH, now: () => Date = () => new Date()): Ledger {
    mkdirSync(path.dirname(file), { recursive: true });
    const lock = `${file}.lock`;
    let fd: number;
    try { fd = openSync(lock, "wx"); } catch { throw new LedgerLockedError(lock); }
    try { writeSync(fd, `${process.pid}\n`); } finally { closeSync(fd); }
    try { return new Ledger(file, readLedger(file), lock, now); }
    catch (e) { try { unlinkSync(lock); } catch { /* ignore */ } throw e; }
  }

  // Read-only view for the offline preflight: no lock, no write. Still verifies the chain.
  static peek(file: string = DEFAULT_LEDGER_PATH): LedgerState { return replay(readLedger(file)); }

  state(): LedgerState { return replay(this.entries); }

  private append(body: LedgerBody): LedgerEntry {
    if (this.closed) throw new Error("ledger is closed");
    const prev = this.entries.at(-1)?.hash ?? GENESIS;
    const base = { ...body, seq: this.entries.length + 1, ts: this.now().toISOString() } as Omit<LedgerEntry, "prev" | "hash">;
    const hash = hashOf(prev, { ...base, prev: undefined });
    const entry = { ...base, prev, hash } as LedgerEntry;
    const fd = openSync(this.file, "a");
    try { writeSync(fd, JSON.stringify(entry) + "\n"); fsyncSync(fd); } finally { closeSync(fd); }
    this.entries.push(entry);
    return entry;
  }

  phaseStart(b: Omit<Extract<LedgerBody, { type: "phase_start" }>, "type">) { return this.append({ type: "phase_start", ...b }); }
  runStart(phase: Phase, caseId: string, runIndex: number) { return this.append({ type: "run_start", phase, caseId, runIndex }); }
  callStart(phase: Phase, kind: CallKind, reservedTokens: number, reservedUsd: number): number {
    const callId = this.nextCall++;
    this.append({ type: "call_start", phase, callId, kind, reservedTokens, reservedUsd });
    return callId;
  }
  callEnd(callId: number, tokens: number, usd: number, estimated: boolean) { return this.append({ type: "call_end", callId, tokens, usd, estimated }); }
  phaseEnd(phase: Phase, status: "complete" | "stopped" | "failed", reason: string | null = null) { return this.append({ type: "phase_end", phase, status, reason }); }

  close() { if (this.closed) return; this.closed = true; try { unlinkSync(this.lockFile); } catch { /* already gone */ } }
}

// ---- admission: may this phase start, given the ledger? Pure over the replayed state. Empty list = allowed. ----
export function admissionProblems(state: LedgerState, phase: Phase, plannedRuns: number, approvedExtra: string | null): string[] {
  const p: string[] = [];
  const used = state.runsByPhase[phase] ?? 0;
  if (state.openCalls > 0) p.push(`the ledger has ${state.openCalls} call(s) that never closed (a crashed run): their reservations are counted, but resolve this before starting another phase`);
  if (isExtraPhase(phase)) {
    const x = EXTRA_PHASES[phase];
    const want = `${phase}:${x.questionRuns}:${x.modelCalls}`;
    if (approvedExtra !== want) p.push(`phase ${phase} is outside the approved schedule (${x.why}); it needs the user's explicit approval, given as --approved-extra=${want}`);
    if (used + plannedRuns > x.questionRuns) p.push(`phase ${phase}: ${used} of its ${x.questionRuns} question-runs are already used`);
    return p;
  }
  const totalMainRuns = (["baseline", "iterate", "final", "injection"] as const).reduce((n, k) => n + (state.runsByPhase[k] ?? 0), 0);
  if (totalMainRuns + plannedRuns > APPROVED_PLAN.totalQuestionRuns) p.push(`approved total of ${APPROVED_PLAN.totalQuestionRuns} question-runs would be exceeded (${totalMainRuns} used, ${plannedRuns} planned)`);
  if (state.mainModelCalls >= APPROVED_PLAN.totalModelCalls) p.push(`the approved ${APPROVED_PLAN.totalModelCalls} model calls are already used`);
  switch (phase) {
    case "baseline":
      if ((state.phaseStarts.baseline ?? 0) > 0) p.push("the baseline has already been started: it is run once (its 66 question-runs are consumed)");
      if (state.finalStarted) p.push("the final evaluation has already started: tuning after it would no longer be holdout-pure");
      break;
    case "iterate":
      if (state.finalStarted) p.push("the final evaluation has already started: iterating after it would no longer be holdout-pure");
      if (!state.baselineComplete) p.push("no completed baseline in the ledger: iterate only after the baseline");
      if (used + plannedRuns > APPROVED_PLAN.iterate.maxQuestionRuns) p.push(`iteration budget: ${used} of ${APPROVED_PLAN.iterate.maxQuestionRuns} question-runs used, ${plannedRuns} planned`);
      break;
    case "final":
      if (state.finalStarted || state.holdoutConsumed) p.push("the final evaluation (the only phase that includes the holdout) has already started: the holdout is consumed and is never evaluated twice");
      if (!state.baselineComplete) p.push("no completed baseline in the ledger: the final evaluation follows the baseline");
      break;
    case "injection":
      if (used + plannedRuns > APPROVED_PLAN.injection.questionRuns) p.push(`injection budget: ${used} of ${APPROVED_PLAN.injection.questionRuns} question-runs used, ${plannedRuns} planned`);
      break;
  }
  return p;
}
