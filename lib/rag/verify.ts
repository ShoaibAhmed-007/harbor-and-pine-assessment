import type { ContextSection } from "./types";
import { normalizeLines, normalizeText, type NormLine } from "./normalize";
import { fragmentLimits, verifyQuote, type QuoteFailure } from "./quotes";
import { completeTableHeaders } from "./tables";
import { otherPropertyReferences, propertyScopeConflict, type PropertyScope } from "./scope";
import { segmentScopeConflict } from "./segments";
import { quantityConflict } from "./conflicts";
import { restrictionContinuations } from "./completeness";
import { verifyQuantities } from "./numbers";
import { extractTemplateCard } from "./templates";
import { recommendation } from "./strings";
import { computeStatus } from "./status";
import { MODEL_REASONS, type ClaimKind, type ModelReason } from "./schema";
import type {
  ModelOutput, StoredReason, VerifiedAnswer, VerifiedAsk, VerifiedClaim, VerifiedNotCovered, VerifiedRelationship, VerifiedSource,
} from "./schema";

// A8 stage 1 (deterministic verification), kept separate from stage 2 (semantic entailment, lib/rag/entailment.ts):
// a claim that passes verifyStage1 is deterministically grounded in its quote, not semantically judged. Status is computed
// only by finalizeAnswer, after stage 2 has had its say (or, in verifyModelOutput, with no stage 2 at all).
// Nothing that fails a check is displayed. Dropped items are returned for logging (the verifier metric).

export const MAX_SPAN_CHARS = 160;
const MAX_FRAGMENTS_ENRICH = 4;
export const MAX_CLAIM_CHARS = 400;
const HANDLE_IN_TEXT = /\bS\d+\b/;
const ACTOR_FINAL_WORDS = new Set(["lead", "manager", "coordinator", "supervisor", "owner", "va"]);
const FALLBACK_ASK_ID = "a1";

export interface Dropped {
  item: "ask" | "claim" | "claim_superseded" | "relationship" | "relationship_source" | "not_covered" | "not_covered_quote";
  id: string;
  failed: string[];       // check codes, e.g. "d1", "d2:not_found", "d3:35", "d4", "d5:text_too_long"
}
export interface VerifyInput {
  output: ModelOutput;
  question: string;                      // the employee's raw message (never the rewritten query)
  context: Map<string, ContextSection>;  // handle map actually sent to the model for this attempt (D1)
  nameMasks: string[];                   // D3 (a); see buildNameMasks
  propertyScope?: PropertyScope;         // D6: the corpus's property names; absent = no property-scope check
  selectedProperty?: string | null;      // normalized name of the property chosen in the interface; it replaces the question as the D6 scope
}
export interface VerifyResult { answer: VerifiedAnswer; dropped: Dropped[]; askFallback: boolean }

// A claim the model submitted that failed a check, with what a regeneration feedback block needs (A8 failure policy).
export interface FailedClaim { id: string; ask_id: string; kind: ClaimKind; text: string; codes: string[]; reason?: string }
// Everything stage 1 establishes, before entailment and before status. `claims` and `relationships` passed D1 to D5 / D1 and D2.
export interface Stage1Result {
  asks: VerifiedAsk[]; askFallback: boolean; asker_role_claim: boolean;
  claims: VerifiedClaim[]; relationships: VerifiedRelationship[]; notCovered: VerifiedNotCovered[];
  dropped: Dropped[]; failedClaims: FailedClaim[];
  asksWithSubmittedClaims: ReadonlySet<string>;   // ask ids for which the model submitted at least one claim
  submitted: { claims: number; relationships: number };   // what the model produced, before any check (A6 step 7a)
}

const hasWord = (haystack: string, word: string) => new RegExp(`(?<![a-z0-9])${word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![a-z0-9])`).test(haystack);

// D4: an authority claim's actor appears in its fragments, or its final word appears in the fragments and the full
// actor string appears in the cited section or the document's owner. (Pulled forward from M2: A1 forbids showing an
// unverified model-written actor.)
export function verifyActor(actor: string | null, fragments: string[], sectionContentMd: string, docOwner: string | null): boolean {
  const a = normalizeText(actor ?? "");
  if (!a) return false;
  const frags = fragments.map(normalizeText).join(" ");
  if (hasWord(frags, a)) return true;
  const last = a.split(" ").pop()!;
  if (!ACTOR_FINAL_WORDS.has(last) || !hasWord(frags, last)) return false;
  return hasWord(normalizeText(sectionContentMd), a) || hasWord(normalizeText(docOwner ?? ""), a);
}

export function verifyStage1(input: VerifyInput): Stage1Result {
  const { question, context, nameMasks, propertyScope, selectedProperty } = input;
  // Strict property scope (selected property only): text or a quotation that refers to ANY other property, in any position (exception, parenthetical, cell), is rejected.
  const foreign = (texts: readonly string[]) => !!selectedProperty && !!propertyScope && texts.some((t) => otherPropertyReferences(t, propertyScope, selectedProperty).length > 0);
  const dropped: Dropped[] = [];
  const failedClaims: FailedClaim[] = [];
  const lineCache = new Map<string, NormLine[]>();
  const linesOf = (s: ContextSection) => lineCache.get(s.section_id) ?? (lineCache.set(s.section_id, normalizeLines(s.content_md)).get(s.section_id)!);
  const quoteCodes = (fs: QuoteFailure[]) => fs.map((f) => `d2:${f.code}`);
  // Table evidence: a complete data row quoted without its table's header row gets the header copied from the source (lib/rag/tables.ts).
  const complete = (handle: string | null, fragments: string[]): string[] => {
    const section = handle === null ? undefined : context.get(handle);
    return section ? completeTableHeaders(fragments, linesOf(section)) : fragments;
  };
  const output: ModelOutput = {
    ...input.output,
    claims: input.output.claims.map((c) => ({ ...c, quote_fragments: complete(c.handle, c.quote_fragments) })),
    relationships: input.output.relationships.map((r) => ({ ...r, sources: r.sources.map((s) => ({ ...s, quote_fragments: complete(s.handle, s.quote_fragments) })) })),
    not_covered: input.output.not_covered.map((n) => ({ ...n, quote_fragments: n.quote_fragments === null ? null : complete(n.handle, n.quote_fragments) })),
  };

  // --- asks: question spans must be verbatim spans of the employee's own message (1.1-C2) ---
  const normQuestion = normalizeText(question);
  const spanBad = (s: { id: string; question_span: string }) => {
    const n = normalizeText(s.question_span);
    return !s.id.trim() || !n || s.question_span.trim().length > MAX_SPAN_CHARS || !normQuestion.includes(n);
  };
  const ids = output.asks.map((a) => a.id);
  const askFallback = output.asks.length === 0 || new Set(ids).size !== ids.length || output.asks.some(spanBad);
  let asks: VerifiedAsk[];
  if (askFallback) {
    output.asks.filter(spanBad).forEach((a) => dropped.push({ item: "ask", id: a.id, failed: ["question_span"] }));
    asks = [{ id: FALLBACK_ASK_ID, question_span: question.trim().slice(0, MAX_SPAN_CHARS) }];
  } else {
    asks = output.asks.map((a) => ({ id: a.id, question_span: a.question_span.trim() }));
  }
  const remap = (id: string) => (askFallback ? FALLBACK_ASK_ID : id);
  const askIds = new Set(asks.map((a) => a.id));

  // --- claims ---
  const claims: VerifiedClaim[] = [];
  const seenText = new Set<string>(), seenId = new Set<string>();
  for (const c of output.claims) {
    const failed: string[] = [];
    const section = context.get(c.handle);
    const askId = remap(c.ask_id);
    const isTemplate = c.kind === "template";

    const d1 = Boolean(section);
    if (!d1) failed.push("d1");

    // D5: structure and hygiene
    const d5f: string[] = [];
    if (![c.id, askId, c.text, c.handle].every((v) => v.trim())) d5f.push("empty_field");
    if (!askIds.has(askId)) d5f.push("unknown_ask");
    if (c.text.trim().length > MAX_CLAIM_CHARS) d5f.push("text_too_long");
    if (HANDLE_IN_TEXT.test(c.text)) d5f.push("handle_in_text");
    const dupKey = `${askId}\u0000${normalizeText(c.text)}`;
    if (seenText.has(dupKey)) d5f.push("duplicate_claim");
    if (seenId.has(c.id)) d5f.push("duplicate_id");
    if (isTemplate && !c.template_id) d5f.push("template_id_missing");
    if (c.template_id && section) {
      if (!section.template_ids.includes(c.template_id)) d5f.push("template_not_in_section");
      else if (isTemplate && !extractTemplateCard(section.content_md, c.template_id)) d5f.push("template_card_missing");
    }
    const limits = fragmentLimits(c.quote_fragments, isTemplate);
    limits.forEach((f) => d5f.push(`fragments_${f.code}`));
    const d5 = d5f.length === 0;
    failed.push(...d5f.map((f) => `d5:${f}`));

    // D2, D3, D4 need the cited section
    let d2 = false, d3 = false, d4: boolean | null = null;
    if (section) {
      const q = verifyQuote(c.quote_fragments, linesOf(section), { isTemplate });
      d2 = q.ok;
      if (!q.ok) failed.push(...quoteCodes(q.failures));
      const idMask = isTemplate && c.template_id && section.template_ids.includes(c.template_id) ? [normalizeText(c.template_id)] : [];
      const n = verifyQuantities(c.text, c.quote_fragments, nameMasks, section.content_md, idMask);
      d3 = n.ok;
      if (!n.ok) failed.push(...n.unsupported.map((u) => `d3:${u}`));
      if (c.kind === "authority") {
        d4 = verifyActor(c.actor, c.quote_fragments, section.content_md, section.doc_owner);
        if (!d4) failed.push("d4");
      }
    }
    // D6: property scope. A claim whose text or quote names only properties other than the one(s) the employee asked about is a rule for the
    // wrong property and is dropped (a claim that names the asked property, or no property, is unaffected; so is a question naming none).
    if (section && propertyScope && propertyScopeConflict(question, c.text, c.quote_fragments, propertyScope, selectedProperty)) failed.push("d6:property_scope");
    // D6b: a value that, in the cited line, belongs only to other properties (exception clauses, per-group values, "does not offer"). Only with a selected property.
    if (section && propertyScope && selectedProperty && segmentScopeConflict({ claimText: c.text, fragments: c.quote_fragments, contentMd: section.content_md, selected: selectedProperty, scope: propertyScope })) failed.push("d6:segment_scope");
    // A template claim displays the source card (title and body, extracted from the stored section, never model text): the card is checked like a quotation.
    const card = section && isTemplate && c.template_id ? extractTemplateCard(section.content_md, c.template_id) : null;
    if (section && foreign([c.text, ...c.quote_fragments, ...(card ? [card.title, card.text] : [])])) failed.push("d6:other_property");
    seenText.add(dupKey); seenId.add(c.id);

    if (failed.length || !section) {
      dropped.push({ item: "claim", id: c.id, failed });
      failedClaims.push({ id: c.id, ask_id: askId, kind: c.kind, text: c.text, codes: failed });
      continue;
    }
    claims.push({
      id: c.id, ask_id: askId, kind: c.kind, text: c.text.trim(), handle: c.handle, section_id: section.section_id,
      section_key: section.section_key, quote_fragments: c.quote_fragments.map((f) => f.trim()),
      actor: c.kind === "authority" ? c.actor!.trim() : null,       // an actor is only ever shown on verified authority claims
      template_id: c.template_id,
      verification: { d1, d2, d3, d4, d5, entailment: null, answers_ask: null, reason: null },   // stage 2 fills these in
    });
  }

  // --- relationships: each source must pass D1 and D2; at least two verified sources from two different sections ---
  const relationships: VerifiedRelationship[] = [];
  const seenRel = new Set<string>();
  output.relationships.forEach((r, ri) => {
    const askId = remap(r.ask_id);
    const id = `relationship[${ri}]`;
    if (!askIds.has(askId)) { dropped.push({ item: "relationship", id, failed: ["unknown_ask"] }); return; }
    const sources: VerifiedSource[] = [];
    for (const s of r.sources) {
      const section = context.get(s.handle);
      if (!section) { dropped.push({ item: "relationship_source", id: `${id}:${s.handle}`, failed: ["d1"] }); continue; }
      if (foreign(s.quote_fragments)) { dropped.push({ item: "relationship_source", id: `${id}:${s.handle}`, failed: ["d6:other_property"] }); continue; }
      const q = verifyQuote(s.quote_fragments, linesOf(section));
      if (!q.ok) {
        // The model's own quote for this source failed. If a claim of the SAME ask from the SAME section survived stage 1, that claim's quote
        // is already verified source text, so it stands in as this source's evidence (the section is still cited, nothing is invented).
        // Otherwise the source is dropped as before.
        const alt = claims.find((c) => c.ask_id === askId && c.section_id === section.section_id);
        dropped.push({ item: "relationship_source", id: `${id}:${s.handle}`, failed: [...quoteCodes(q.failures), ...(alt ? ["salvaged_from_claim"] : [])] });
        if (alt) sources.push({ handle: s.handle, section_id: section.section_id, section_key: section.section_key, quote_fragments: [...alt.quote_fragments] });
        continue;
      }
      sources.push({ handle: s.handle, section_id: section.section_id, section_key: section.section_key,
        quote_fragments: s.quote_fragments.map((f) => f.trim()) });
    }
    if (new Set(sources.map((s) => s.section_id)).size < 2) {
      dropped.push({ item: "relationship", id, failed: ["fewer_than_two_sections"] });
      return;
    }
    // Type guard: "complementary" means the sources can all be true together AND say so. Two sources that give different values of the same
    // dimension for the same event, with nothing in either quote that explains the difference (a stage, a case, a property), are an
    // unresolved ambiguity: it is shown as one, with the escalation recommendation, never as complementary (lib/rag/conflicts.ts quantityConflict).
    let type = r.type;
    if (type === "complementary") {
      const flat = sources.map((s) => ({ id: s.section_id, text: s.quote_fragments.join(" ") }));
      const clash = flat.some((a, i) => flat.slice(i + 1).some((b) => a.id !== b.id && quantityConflict(a.text, b.text, propertyScope)));
      if (clash) { type = "ambiguity"; dropped.push({ item: "relationship", id, failed: ["retyped_complementary_to_ambiguity"] }); }
    }
    // A side of a conflict is shown with the restriction the same line states right after it (verbatim, appended in line order, only if it still
    // verifies as a quote): "... decides whether to cancel the booking. The VA never cancels on their own."
    if (type !== "complementary") {
      for (const s of sources) {
        const sec = context.get(s.handle);
        if (!sec || s.quote_fragments.length >= MAX_FRAGMENTS_ENRICH) continue;
        for (const extra of restrictionContinuations(sec, s.quote_fragments)) {
          if (foreign([extra])) continue;                     // an appended continuation is quotation text too
          const next = [...s.quote_fragments, extra];
          if (verifyQuote(next, linesOf(sec)).ok) s.quote_fragments = next;
        }
      }
    }
    const key = `${askId}|${type}|${[...new Set(sources.map((s) => s.section_id))].sort().join(",")}`;
    if (seenRel.has(key)) { dropped.push({ item: "relationship", id, failed: ["duplicate_relationship"] }); return; }
    seenRel.add(key);
    const owners = [...new Set(sources.map((s) => context.get(s.handle)!.doc_owner?.trim() ?? "").filter(Boolean))];
    relationships.push({
      ask_id: askId, type, sources, owners,
      recommendation: type === "complementary" ? null : recommendation(owners),   // never reconciled; escalate
    });
  });

  // --- not_covered: quotes verified with D1 and D2; sop_says_not_covered and excluded_resource need one ---
  const notCovered: VerifiedNotCovered[] = [];
  const seenNc = new Set<string>();
  output.not_covered.forEach((n, ni) => {
    const askId = remap(n.ask_id);
    const id = `not_covered[${ni}]`;
    if (!askIds.has(askId)) { dropped.push({ item: "not_covered", id, failed: ["unknown_ask"] }); return; }
    // Defence in depth: `unverified` is server-generated only. The schema already rejects it; refuse it here too.
    if (!(MODEL_REASONS as readonly string[]).includes(n.reason as string)) {
      dropped.push({ item: "not_covered", id, failed: ["invalid_reason"] }); return;
    }
    let cited: { section: ContextSection; fragments: string[] } | null = null;
    if (n.handle !== null || n.quote_fragments !== null) {
      const section = n.handle !== null ? context.get(n.handle) : undefined;
      if (!section) dropped.push({ item: "not_covered_quote", id, failed: ["d1"] });
      else if (n.quote_fragments === null) dropped.push({ item: "not_covered_quote", id, failed: ["d2:fragment_count"] });
      else if (foreign(n.quote_fragments)) dropped.push({ item: "not_covered_quote", id, failed: ["d6:other_property"] });   // the absence is then stated without a quotation
      else {
        const q = verifyQuote(n.quote_fragments, linesOf(section));
        if (q.ok) cited = { section, fragments: n.quote_fragments.map((f) => f.trim()) };
        else dropped.push({ item: "not_covered_quote", id, failed: quoteCodes(q.failures) });
      }
    }
    let reason: StoredReason = n.reason as ModelReason;
    if ((reason === "sop_says_not_covered" || reason === "excluded_resource") && !cited) reason = "absent";   // A8 downgrade
    const key = `${askId}|${reason}|${cited?.section.section_id ?? ""}`;
    if (seenNc.has(key)) { dropped.push({ item: "not_covered", id, failed: ["duplicate_item"] }); return; }
    seenNc.add(key);
    notCovered.push({
      ask_id: askId, reason, handle: cited ? n.handle : null, section_id: cited?.section.section_id ?? null,
      section_key: cited?.section.section_key ?? null, quote_fragments: cited?.fragments ?? null,
    });
  });

  const asksWithSubmittedClaims = new Set(output.claims.map((c) => remap(c.ask_id)));
  return { asks, askFallback, asker_role_claim: output.asker_role_claim, claims, relationships, notCovered, dropped, failedClaims,
    asksWithSubmittedClaims, submitted: { claims: output.claims.length, relationships: output.relationships.length } };
}

// Status (A7) over what survived stage 1 and, when it ran, stage 2. `claims` and `relationships` default to the stage 1
// survivors; the pipeline passes the entailment survivors and the stage 2 drops instead.
export function finalizeAnswer(s1: Stage1Result, kept?: { claims: VerifiedClaim[]; relationships: VerifiedRelationship[]; dropped: Dropped[] }): VerifyResult {
  const relationships = kept?.relationships ?? s1.relationships;
  const dropped = [...s1.dropped, ...(kept?.dropped ?? [])];
  // A claim that only restates a side of a reported conflict (its quote lies inside that side's quote, same ask, same section) is shown once, in
  // the conflict block, so that one side never appears as "the answer" before the conflict is revealed. Claims with other quotes stay.
  const sideText = new Map<string, string>();
  for (const r of relationships.filter((x) => x.type !== "complementary")) for (const s of r.sources) {
    const k = `${r.ask_id}|${s.section_id}`; sideText.set(k, `${sideText.get(k) ?? ""} ${s.quote_fragments.map(normalizeText).join(" ")}`);
  }
  const restates = (c: VerifiedClaim) => { const t = sideText.get(`${c.ask_id}|${c.section_id}`); return !!t && c.quote_fragments.every((f) => t.includes(normalizeText(f))); };
  const claims = (kept?.claims ?? s1.claims).filter((c) => {
    if (!restates(c)) return true;
    dropped.push({ item: "claim_superseded", id: c.id, failed: ["restates_side_of_conflict"] });
    return false;
  });
  const fin = computeStatus({ asks: s1.asks, claims, relationships, notCovered: s1.notCovered, asksWithSubmittedClaims: s1.asksWithSubmittedClaims });
  fin.superseded.forEach((id) => dropped.push({ item: "claim_superseded", id, failed: ["superseded_by_absence"] }));
  return {
    answer: { asks: s1.asks, asker_role_claim: s1.asker_role_claim, claims: fin.claims, relationships,
      not_covered: fin.notCovered, status: fin.status },
    dropped, askFallback: s1.askFallback,
  };
}

// Stage 1 plus status with no semantic entailment (the M1 behaviour; kept for tests and tools that never call a verifier).
export function verifyModelOutput(input: VerifyInput): VerifyResult {
  return finalizeAnswer(verifyStage1(input));
}
