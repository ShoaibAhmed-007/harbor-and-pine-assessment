import { z } from "zod";
import type { ContextSection } from "./types";
import type { Dropped, FailedClaim, Stage1Result } from "./verify";
import { contentStems } from "./conflicts";
import { quantityUnits } from "./quantities";
export { quantityUnits } from "./quantities";
import { ENTAILMENT_VERDICTS, type EntailmentVerdict, type VerifiedAsk, type VerifiedClaim, type VerifiedRelationship } from "./schema";

// A8 stage 2, semantic entailment. One batched call per answer attempt to the verifier model at temperature 0.
// Per claim the verifier returns verdict (supported, partial, unsupported), answers_ask and a short internal reason (logged,
// never displayed); per relationship it returns type_ok. This module is pure: the transport lives in lib/rag/verifier.ts.

// ---- wire schema (strict structured output; every key required, nothing optional) ----
const ClaimVerdict = z.strictObject({ id: z.string(), verdict: z.enum(ENTAILMENT_VERDICTS), answers_ask: z.boolean(), reason: z.string() });
const RelationshipVerdict = z.strictObject({ id: z.string(), type_ok: z.boolean() });
export const EntailmentShape = z.strictObject({ claims: z.array(ClaimVerdict), relationships: z.array(RelationshipVerdict) });
export type EntailmentOutput = z.infer<typeof EntailmentShape>;

export type EntailmentParse = { ok: true; data: EntailmentOutput } | { ok: false; error: string };
export function parseEntailmentOutput(raw: unknown): EntailmentParse {
  let value = raw;
  if (typeof raw === "string") {
    try { value = JSON.parse(raw); } catch { return { ok: false, error: "verifier output is not valid JSON" }; }
  }
  const r = EntailmentShape.safeParse(value);
  if (r.success) return { ok: true, data: r.data };
  const first = r.error.issues[0];
  return { ok: false, error: `verifier output failed schema validation at ${first.path.join(".") || "(root)"}: ${first.message}` };
}

export function entailmentJsonSchema(): Record<string, unknown> {
  const { $schema: _ignored, ...schema } = z.toJSONSchema(EntailmentShape) as Record<string, unknown>;
  void _ignored;
  return schema;
}

// ---- input (A8: claim text, kind, actor, the ask's question span, quote fragments, heading path and owner) ----
export interface EntailmentClaimInput {
  id: string; kind: string; actor: string | null; text: string; question_span: string; quote_fragments: string[];
  heading_path: string; owner: string | null;
}
export interface EntailmentRelationshipInput {
  id: string; type: string; question_span: string;
  sources: { heading_path: string; owner: string | null; quote_fragments: string[] }[];
}
export interface EntailmentInput { claims: EntailmentClaimInput[]; relationships: EntailmentRelationshipInput[] }

// Relationship ids are assigned by the server ("r1", "r2", ...) in the order of the verified relationships.
export const relationshipId = (index: number) => `r${index + 1}`;

export function buildEntailmentInput(s1: Pick<Stage1Result, "asks" | "claims" | "relationships">, context: Map<string, ContextSection>): EntailmentInput {
  const span = (askId: string) => s1.asks.find((a) => a.id === askId)?.question_span ?? "";
  const meta = (handle: string) => {
    const sec = context.get(handle);
    return { heading_path: (sec?.heading_path ?? []).slice(1).join(" > "), owner: sec?.doc_owner ?? null };
  };
  return {
    claims: s1.claims.map((c) => ({ id: c.id, kind: c.kind, actor: c.actor, text: c.text, question_span: span(c.ask_id),
      quote_fragments: c.quote_fragments, ...meta(c.handle) })),
    relationships: s1.relationships.map((r, i) => ({ id: relationshipId(i), type: r.type, question_span: span(r.ask_id),
      sources: r.sources.map((s) => ({ ...meta(s.handle), quote_fragments: s.quote_fragments })) })),
  };
}

// ---- validation of the verifier's answer against the ids the server sent ----
export interface ClaimJudgement { verdict: EntailmentVerdict; answers_ask: boolean; reason: string }
export type EntailmentValidation =
  | { ok: true; claims: Map<string, ClaimJudgement>; relationships: Map<string, boolean>; missingClaims: string[]; missingRelationships: string[] }
  | { ok: false; error: "unknown_id" | "duplicate_id" };

const MAX_REASON_CHARS = 300;

// An id the server never sent, or an id judged twice, invalidates the whole batch (the verifier cannot be trusted to have kept its
// answers attached to the right items). An id the verifier simply left out is judged unsupported / type not ok: nothing is
// ever kept on the strength of a missing verdict.
export function validateEntailment(expected: { claimIds: string[]; relationshipIds: string[] }, out: EntailmentOutput): EntailmentValidation {
  const wantClaims = new Set(expected.claimIds), wantRels = new Set(expected.relationshipIds);
  const claims = new Map<string, ClaimJudgement>(), relationships = new Map<string, boolean>();
  for (const c of out.claims) {
    if (!wantClaims.has(c.id)) return { ok: false, error: "unknown_id" };
    if (claims.has(c.id)) return { ok: false, error: "duplicate_id" };
    claims.set(c.id, { verdict: c.verdict, answers_ask: c.answers_ask, reason: c.reason.trim().slice(0, MAX_REASON_CHARS) });
  }
  for (const r of out.relationships) {
    if (!wantRels.has(r.id)) return { ok: false, error: "unknown_id" };
    if (relationships.has(r.id)) return { ok: false, error: "duplicate_id" };
    relationships.set(r.id, r.type_ok);
  }
  return { ok: true, claims, relationships, missingClaims: expected.claimIds.filter((id) => !claims.has(id)),
    missingRelationships: expected.relationshipIds.filter((id) => !relationships.has(id)) };
}

// ---- applying the verdicts (A8 failure policy) ----
export interface EntailmentApplied {
  claims: VerifiedClaim[]; relationships: VerifiedRelationship[]; dropped: Dropped[]; failedClaims: FailedClaim[];
  // Every judgement, kept or dropped, for the entailment llm_calls row. Reasons live here and in citations.verification only.
  judgements: { id: string; verdict: EntailmentVerdict; answers_ask: boolean; reason: string; kept: boolean; missing: boolean; rescued: boolean }[];
}

// A claim that CORRECTS a value the question asserts ("The pet fee is $50 per night, correct?" against a quote giving $75 per stay) does not
// affirm the question's wording, so a verifier may judge answers_ask = false although the claim is exactly the answer. Such a claim is kept
// only when ALL of these hold: the verifier found it SUPPORTED by its quote; it shares at least two content words with the ask's question span
// (it is about the same thing); and the span states a quantity (money, percent or a time/size unit) that the claim's text and quote state
// differently for the same unit and never state as asked. Support is never relaxed: an unsupported or partial claim is dropped as before.
export function isPremiseCorrection(span: string, claimText: string, fragments: string[]): boolean {
  const asked = quantityUnits(span);
  if (!asked.size) return false;
  const stated = quantityUnits([claimText, ...fragments].join(" "));
  const differs = [...asked].some(([unit, values]) => { const s = stated.get(unit); return !!s && s.size > 0 && ![...values].some((v) => s.has(v)); });
  if (!differs) return false;
  const a = contentStems(span, []); let shared = 0;
  for (const w of contentStems(claimText, [])) if (a.has(w)) shared++;
  return shared >= 2;
}

// Drop codes are short on purpose: summarizeDrops turns them into `claim:<code>` keys that the admin allowlist accepts.
const DROP_CODE = { partial: "e_partial", unsupported: "e_unsupported", notAnswering: "e_not_answering" } as const;

export function applyEntailment(s1: Pick<Stage1Result, "claims" | "relationships"> & { asks?: VerifiedAsk[] }, v: Extract<EntailmentValidation, { ok: true }>): EntailmentApplied {
  const dropped: Dropped[] = [], failedClaims: FailedClaim[] = [], judgements: EntailmentApplied["judgements"] = [];
  const claims: VerifiedClaim[] = [];
  for (const c of s1.claims) {
    const j = v.claims.get(c.id);
    const missing = !j;
    const verdict: EntailmentVerdict = j?.verdict ?? "unsupported";
    const answersAsk = j?.answers_ask ?? false;
    const reason = j?.reason ?? "no verdict returned";
    const span = s1.asks?.find((a) => a.id === c.ask_id)?.question_span ?? "";
    const rescued = verdict === "supported" && !answersAsk && !!span && isPremiseCorrection(span, c.text, c.quote_fragments);
    const kept = verdict === "supported" && (answersAsk || rescued);
    // The verifier's own answers_ask stays in the judgement log; the private reason records why the claim was kept anyway.
    const shownReason = rescued ? `${reason} [kept: states the documented value for a value the question asserts]`.slice(0, 300) : reason;
    judgements.push({ id: c.id, verdict, answers_ask: answersAsk, reason: shownReason, kept, missing, rescued });
    if (kept) {
      claims.push({ ...c, verification: { ...c.verification, entailment: verdict, answers_ask: answersAsk || rescued, reason: shownReason } });
      continue;
    }
    // supported but not answering its ask is its own failure; a partial or unsupported verdict is reported as such
    const code = verdict === "partial" ? DROP_CODE.partial : verdict === "unsupported" ? DROP_CODE.unsupported : DROP_CODE.notAnswering;
    dropped.push({ item: "claim", id: c.id, failed: [code] });
    failedClaims.push({ id: c.id, ask_id: c.ask_id, kind: c.kind, text: c.text, codes: [`entailment:${verdict}${verdict === "supported" ? ":not_answering_ask" : ""}`], reason });
  }
  const relationships: VerifiedRelationship[] = [];
  s1.relationships.forEach((r, i) => {
    const id = relationshipId(i);
    if (v.relationships.get(id) === true) relationships.push({ ...r, type_ok: true });
    else dropped.push({ item: "relationship", id, failed: ["type_not_ok"] });
  });
  return { claims, relationships, dropped, failedClaims, judgements };
}
