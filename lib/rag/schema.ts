import { z } from "zod";

// A7: two schemas that must not be confused (1.1-C1).
//  - ModelOutput: sent to OpenAI as the strict structured-output schema and used to parse its reply.
//    not_covered.reason has exactly four values; `unverified` is rejected.
//  - VerifiedAnswer: server-only, stored in messages.answer. Its reason set adds `unverified`, which only the
//    status step creates, always with handle and quote_fragments null.

export const MODEL_REASONS = ["absent", "sop_says_not_covered", "excluded_resource", "needs_unstated_step"] as const;
export const STORED_REASONS = [...MODEL_REASONS, "unverified"] as const;
export const CLAIM_KINDS = ["fact", "procedure", "authority", "exception", "template"] as const;
export const RELATIONSHIP_TYPES = ["contradiction", "ambiguity", "complementary"] as const;

export type ModelReason = (typeof MODEL_REASONS)[number];
export type StoredReason = (typeof STORED_REASONS)[number]; // ModelReason | 'unverified'
export type ClaimKind = (typeof CLAIM_KINDS)[number];
export type RelationshipType = (typeof RELATIONSHIP_TYPES)[number];

// Wire shape: every key required, nullable instead of optional, additionalProperties false at every level.
// Counts and lengths are NOT in the JSON schema (A7); they are enforced after parsing.
const Ask = z.strictObject({ id: z.string(), question_span: z.string() });
const Claim = z.strictObject({
  id: z.string(), ask_id: z.string(), kind: z.enum(CLAIM_KINDS), text: z.string(), handle: z.string(),
  quote_fragments: z.array(z.string()), actor: z.string().nullable(), template_id: z.string().nullable(),
});
const RelationshipSource = z.strictObject({ handle: z.string(), quote_fragments: z.array(z.string()) });
const Relationship = z.strictObject({
  ask_id: z.string(), type: z.enum(RELATIONSHIP_TYPES), sources: z.array(RelationshipSource),
});
const NotCovered = z.strictObject({
  ask_id: z.string(), reason: z.enum(MODEL_REASONS), handle: z.string().nullable(),
  quote_fragments: z.array(z.string()).nullable(),
});
export const ModelOutputShape = z.strictObject({
  asks: z.array(Ask), asker_role_claim: z.boolean(), claims: z.array(Claim),
  relationships: z.array(Relationship), not_covered: z.array(NotCovered),
});

export const MAX_ASKS = 4;
export const MAX_CLAIMS = 10;
// Top-level counts only. An empty asks array is accepted here because A7 handles it with the single-ask
// fallback. Per-item limits (fragment counts, lengths, relationship sources) drop that one item in verification
// (D5, A8) instead of discarding the whole answer.
export const ModelOutputSchema = ModelOutputShape.superRefine((v, ctx) => {
  if (v.asks.length > MAX_ASKS) ctx.addIssue({ code: "custom", message: `more than ${MAX_ASKS} asks`, path: ["asks"] });
  if (v.claims.length > MAX_CLAIMS) ctx.addIssue({ code: "custom", message: `more than ${MAX_CLAIMS} claims`, path: ["claims"] });
});
export type ModelOutput = z.infer<typeof ModelOutputShape>;

export type ParseResult = { ok: true; data: ModelOutput } | { ok: false; error: string };
// Never throws. Accepts the raw model text or an already-parsed value.
export function parseModelOutput(raw: unknown): ParseResult {
  let value = raw;
  if (typeof raw === "string") {
    try { value = JSON.parse(raw); } catch { return { ok: false, error: "model output is not valid JSON" }; }
  }
  const r = ModelOutputSchema.safeParse(value);
  if (r.success) return { ok: true, data: r.data };
  const first = r.error.issues[0];
  return { ok: false, error: `model output failed schema validation at ${first.path.join(".") || "(root)"}: ${first.message}` };
}

// The JSON schema sent to OpenAI (strict structured outputs), derived from the same zod shape.
export function modelOutputJsonSchema(): Record<string, unknown> {
  const { $schema: _ignored, ...schema } = z.toJSONSchema(ModelOutputShape) as Record<string, unknown>;
  void _ignored;
  return schema;
}

// ---- VerifiedAnswer (server-only) ----
export const ENTAILMENT_VERDICTS = ["supported", "partial", "unsupported"] as const;
export type EntailmentVerdict = (typeof ENTAILMENT_VERDICTS)[number];
// A8: stored per citation in citations.verification. Stage 2 fills entailment, answers_ask and reason; they stay null only on paths
// that never ran it (verifyModelOutput). `reason` is internal: it is logged and stored, never displayed and never sent to a client
// (lib/chat/sanitize.ts strips it at every API boundary).
export interface ClaimVerification {
  d1: boolean; d2: boolean; d3: boolean; d4: boolean | null; d5: boolean;
  entailment: EntailmentVerdict | null; answers_ask: boolean | null; reason: string | null;
}
export interface VerifiedAsk { id: string; question_span: string }
export interface VerifiedClaim {
  id: string; ask_id: string; kind: ClaimKind; text: string; handle: string; section_id: string; section_key: string;
  quote_fragments: string[]; actor: string | null; template_id: string | null; verification: ClaimVerification;
}
export interface VerifiedSource { handle: string; section_id: string; section_key: string; quote_fragments: string[] }
export interface VerifiedRelationship {
  ask_id: string; type: RelationshipType; sources: VerifiedSource[];
  owners: string[];                 // deduplicated owner metadata of the cited documents
  recommendation: string | null;    // fixed string for contradiction and ambiguity only
  type_ok?: boolean;                // stage 2 judged the type correct (a relationship it rejected is dropped, so only true is stored)
}
export interface VerifiedNotCovered {
  ask_id: string; reason: StoredReason; handle: string | null; section_id: string | null; section_key: string | null;
  quote_fragments: string[] | null;
}
export type AnswerStatus = "answered" | "partial" | "not_covered";
export interface VerifiedAnswer {
  asks: VerifiedAsk[]; asker_role_claim: boolean; claims: VerifiedClaim[]; relationships: VerifiedRelationship[];
  not_covered: VerifiedNotCovered[]; status: AnswerStatus;
}

// Runtime validator for stored/returned answers: five reasons, and `unverified` never carries a quote.
export const VerifiedAnswerSchema = z.object({
  asks: z.array(z.object({ id: z.string(), question_span: z.string() })),
  asker_role_claim: z.boolean(),
  claims: z.array(z.object({
    id: z.string(), ask_id: z.string(), kind: z.enum(CLAIM_KINDS), text: z.string(), handle: z.string(),
    section_id: z.string(), section_key: z.string(), quote_fragments: z.array(z.string()),
    actor: z.string().nullable(), template_id: z.string().nullable(),
    verification: z.object({ d1: z.boolean(), d2: z.boolean(), d3: z.boolean(), d4: z.boolean().nullable(), d5: z.boolean(),
      entailment: z.enum(ENTAILMENT_VERDICTS).nullable(), answers_ask: z.boolean().nullable(), reason: z.string().nullable() }),
  })),
  relationships: z.array(z.object({
    ask_id: z.string(), type: z.enum(RELATIONSHIP_TYPES),
    sources: z.array(z.object({ handle: z.string(), section_id: z.string(), section_key: z.string(), quote_fragments: z.array(z.string()) })),
    owners: z.array(z.string()), recommendation: z.string().nullable(), type_ok: z.boolean().optional(),
  })),
  not_covered: z.array(z.object({
    ask_id: z.string(), reason: z.enum(STORED_REASONS), handle: z.string().nullable(), section_id: z.string().nullable(),
    section_key: z.string().nullable(), quote_fragments: z.array(z.string()).nullable(),
  }).refine((n) => n.reason !== "unverified" || (n.handle === null && n.quote_fragments === null),
    { message: "unverified items carry no handle or quote" })),
  status: z.enum(["answered", "partial", "not_covered"]),
});
