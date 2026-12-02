import { propertyById } from "@/lib/shared/properties";
import { isUiAnswer, type UiAnswer, type UiCitation, type UiClaim } from "@/lib/shared/types";

// API response sanitization (A8: the entailment reason is "logged, never displayed"). Every answer and citation that leaves the server
// goes through here, whether it was just produced (POST /api/chat) or read back from storage (GET /api/sessions/[id], including rows
// stored before entailment existed). The copies are built from an explicit allowlist of UiAnswer / UiCitation fields, so a verification
// record, a verifier reason or any future internal field cannot reach a client by being added to a stored object.

const pick = <T extends object>(o: object, keys: readonly (keyof T)[]): T => {
  const out: Record<string, unknown> = {};
  for (const k of keys) out[k as string] = (o as Record<string, unknown>)[k as string];
  return out as T;
};

const CLAIM_KEYS = ["id", "ask_id", "kind", "text", "handle", "section_id", "section_key", "quote_fragments", "actor", "template_id"] as const;
const SOURCE_KEYS = ["handle", "section_id", "section_key", "quote_fragments"] as const;
const NOT_COVERED_KEYS = ["ask_id", "reason", "handle", "section_id", "section_key", "quote_fragments"] as const;
const CITATION_KEYS = ["section_id", "section_key", "kind", "quote_fragments", "ordinal"] as const;

// Returns null for anything that is not a well-formed answer (the UI shows a generic error for a null answer on a non-error message).
export function toClientAnswer(raw: unknown): UiAnswer | null {
  if (raw === null || raw === undefined || !isUiAnswer(raw)) return null;
  const a = raw as UiAnswer;
  return {
    asks: a.asks.map((x) => ({ id: x.id, question_span: x.question_span })),
    asker_role_claim: a.asker_role_claim,
    claims: a.claims.map((c) => pick<UiClaim>(c, CLAIM_KEYS)),
    relationships: a.relationships.map((r) => ({
      ask_id: r.ask_id, type: r.type, sources: r.sources.map((s) => pick<UiAnswer["relationships"][number]["sources"][number]>(s, SOURCE_KEYS)),
      owners: [...r.owners], recommendation: r.recommendation,
    })),
    not_covered: a.not_covered.map((n) => pick<UiAnswer["not_covered"][number]>(n, NOT_COVERED_KEYS)),
    status: a.status,
    ...(typeof a.property_scope === "string" && a.property_scope !== "all" && propertyById(a.property_scope) ? { property_scope: a.property_scope } : {}),
  };
}

export function toClientCitations(rows: readonly object[]): UiCitation[] {
  return rows.map((r) => pick<UiCitation>(r, CITATION_KEYS));
}
