// Client-safe shapes of the API payloads (the UI may not import lib/rag). tests/unit/ui-types.test.ts proves, at compile
// time, that the server's VerifiedAnswer is assignable to UiAnswer, so the two cannot drift apart silently.
import type { StoredReason } from "./strings";

export type AnswerStatus = "answered" | "partial" | "not_covered";
export type MessageStatus = AnswerStatus | "error";
export type ClaimKind = "fact" | "procedure" | "authority" | "exception" | "template";
export type RelationshipType = "contradiction" | "ambiguity" | "complementary";

export interface UiClaim {
  id: string; ask_id: string; kind: ClaimKind; text: string; handle: string; section_id: string; section_key: string;
  quote_fragments: string[]; actor: string | null; template_id: string | null;
}
export interface UiSourceRef { handle: string; section_id: string; section_key: string; quote_fragments: string[] }
export interface UiRelationship {
  ask_id: string; type: RelationshipType; sources: UiSourceRef[]; owners: string[]; recommendation: string | null;
}
export interface UiNotCovered {
  ask_id: string; reason: StoredReason; handle: string | null; section_id: string | null; section_key: string | null;
  quote_fragments: string[] | null;
}
export interface UiAnswer {
  asks: { id: string; question_span: string }[]; asker_role_claim: boolean; claims: UiClaim[];
  relationships: UiRelationship[]; not_covered: UiNotCovered[]; status: AnswerStatus;
  // The canonical property id the answer was generated under (set by the server only for a property-scoped answer). Absent = all properties
  // or an answer stored before property scoping existed. Source cards use this, never the currently selected property.
  property_scope?: string;
}
export interface UiCitation { section_id: string; section_key: string; kind: "claim" | "relationship" | "not_covered"; quote_fragments: string[]; ordinal: number }
export interface UiMessage {
  id: string; role: "user" | "assistant"; status: MessageStatus | null; content: string; answer: UiAnswer | null;
  citations: UiCitation[]; created_at?: string;
}
export interface UiSession { id: string; title: string; created_at: string; updated_at: string }

// GET /api/sources: everything a source card shows. Nothing here is inferred by the UI.
export interface SourceInfo {
  id: string; section_key: string; part: number; heading_path: string[]; content_md: string; is_active: boolean;
  doc: { doc_key: string; title: string; owner: string | null; last_reviewed: string | null; version: number; status: string };
  templates: { id: string; title: string; text: string }[];
  // current: the section is active; updated: superseded and an active section with the same key exists; removed: no active section with that key.
  currency: { state: "current" | "updated" | "removed"; current_section_id: string | null };
  // Present only when the request carried a property: how the full section may be shown for that property (lib/rag/sourcescope.ts).
  scope?: { property: string; expansion: "full" | "filtered" | "disabled"; hidden_rows: number };
}

// Runtime guard: the UI renders only a well-formed, server-verified answer; anything else becomes a generic error.
export function isUiAnswer(v: unknown): v is UiAnswer {
  if (!v || typeof v !== "object") return false;
  const a = v as Record<string, unknown>;
  return Array.isArray(a.asks) && Array.isArray(a.claims) && Array.isArray(a.relationships) && Array.isArray(a.not_covered)
    && typeof a.asker_role_claim === "boolean" && (a.status === "answered" || a.status === "partial" || a.status === "not_covered");
}

// ---- SOP Library (read-only): GET /api/sops and GET /api/sops/{docKey}. Everything comes from the stored corpus; nothing is generated. ----
export type LibraryBadge = "shared" | "all_properties" | "property_specific" | "multi_property" | "mixed";
export interface LibraryDoc {
  doc_key: string; title: string; owner: string | null; last_reviewed: string | null; version: number; applies_to: string | null; section_count: number;
}
export interface LibrarySection {
  id: string; section_key: string; part: number; depth: number; numbering: string | null; heading: string | null;
  badge: LibraryBadge; badge_properties: string[];            // canonical property ids named by the section's heading (property-specific / multi-property)
  mode: "full" | "filtered" | "disabled";                     // how much of the stored text may be shown for the requested property
  hidden_rows: number;                                        // lines for other properties not shown (mode "filtered")
  content_md: string | null;                                  // the stored text, unchanged lines only; null when mode is "disabled"
}
export interface LibraryDocument { document: LibraryDoc; property: string; hidden_sections: number; sections: LibrarySection[] }
export interface LibraryHit { doc_key: string; doc_title: string; section_id: string | null; section_key: string | null; heading: string | null; hit_in: "title" | "heading" | "content"; snippet: string }
export interface LibraryList { property: string; documents: (LibraryDoc & { matches?: number })[]; hits: LibraryHit[]; query: string | null; hidden_sections: number }
