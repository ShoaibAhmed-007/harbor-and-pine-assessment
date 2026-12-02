# Property-scoped answers: rules, evidence and limits

Status: implemented and tested locally with scripted models, fakes and the real parsed corpus. **Not evaluated with real embeddings or a real
model.** SPEC.md v1.1, the SOPs, the frozen evaluation dataset and the generation/verifier prompts are unchanged. No schema change.

## What the selector does
The top-bar selector sets two independent things: the visual atmosphere (`useAtmosphere`, illustrative scenery) and the retrieval property
(`useProperty`, stored as `hp.property`). The chat request carries the property in its own field, `property` (a canonical id from
`lib/shared/properties.ts`; invalid values are a 400 and nothing is stored). "All properties" is the default and the original behaviour.

## Applicability: what the text establishes
Applicability is computed at request time from each section's headings only (`lib/rag/applicability.ts`; property names come from the corpus;
no section ids or answers are hard-coded). A property name inside body text is not exclusivity.

| computed kind | rule | eligible for | sections |
|---|---|---|---|
| specific | the deepest scoping heading names one property | that property | 5 (SOP01#4 Bellview and Oak subsections, SOP03#3.1, #3.2, #3.3) |
| multi | that heading names several | each of them | 1 (SOP03#3.4: Riverside Duplex A and B) |
| explicit all | a heading says "all"/"every property" | everyone | 2 (SOP03#2, SOP07#2): the only sections whose text **states** they are global |
| unstated, no property mentioned | nothing scopes it | everyone (treated as shared) | 72 incl. the ten `#0` preambles. Shared because nothing says otherwise, **not** confirmed global. |
| unstated, property mentioned in the body | nothing scopes it, but rows/clauses name properties | everyone (see below) | 19 |

Manual audit of the 19 (not computed): 17 are MIXED_CONTENT (global text plus rows/clauses for individual properties: SOP01#2, SOP02#2, #4.1,
#5.2, SOP03#4, SOP04#2, #4, SOP05#5.1, SOP06#5, SOP08#2, #4, #6, #7, SOP09#2, #4, SOP10#5, #7) and 2 are AMBIGUOUS (SOP01#6 "Otherwise call the
on-call manager"; SOP07#4, where "Riverside" and the people-count trigger are not defined per property). SOP03#3.4 is multi-property with per-unit
lines (spaces 1-2 Unit A, 3-4 Unit B) that are not separable. `tests/unit/property-scope.test.ts` fails if the computed counts change.

## Where scoping is enforced
1. **Retrieval** (`lib/rag/retrieve.ts`): ineligible sections never enter the context (direct hits, cross-reference additions, tier 2 corpus).
   `hybrid_search` has no property filter, so the vector and full-text lists are lengthened by the number of ineligible sections for the selected
   property (counted from the corpus headings): `k_vec = 20 + n`, `k_fts = 20 + n`, `k_out = 40 + 2n`. After filtering, at least 20 eligible
   candidates remain in each list, so an eligible section is no longer lost merely because excluded sections occupied candidate slots. **This is not the same
   as running the unscoped search over only the eligible sections.** A reciprocal-rank-fusion score is the sum of 1/(60 + rank) over the lists, and the rank
   is the section's position in the UNFILTERED list: excluded sections still occupy positions, so an eligible section keeps the score it would have had in the
   unscoped search. Removing the excluded sections does not renumber the others, and it shifts later positions by different amounts in the vector and
   keyword lists, so the order among eligible sections can differ slightly from a search over a corpus that never contained the excluded ones. What is
   preserved is the scoring rule, the order the unscoped search gives the eligible sections, and the final limit of 12. All properties uses the original
   call. The confidence gate sees only eligible rows.
2. **Claim verification** (`verifyStage1`): D6 uses the selected property as the scope, and D6b (`lib/rag/segments.ts`) drops a claim that asserts a
   value that, in its cited line, belongs only to other properties. D6b reads exactly three written patterns, never anything else:
   `<value> at all properties except <P>, where <other>` (SOP10#5), `<value> (<P>: <other>)` (SOP02#2), `**<value>** for <properties>` (SOP02#5.2),
   plus "`<P>` does not offer `<thing>`" for the matching table row (SOP02#4.1). Every other line is not judged by D6b (see the strict rule below).
3. **Aliases** (`lib/rag/scope.ts`): "Bellview 1207"; "Riverside A", "Riverside A & B", "each Riverside unit"; a bare "Riverside" counts as the
   Riverside group for claim checks (it is never evidence that one particular unit is meant, and never changes eligibility). The company name
   "Harbor & Pine Stays" is never a property.
4. **Follow-up rewrite history** (`lib/chat/history.ts`): for a scoped request the rewrite model sees the employee's earlier questions but only assistant
   answers whose stored `property_scope` equals the requested property. Answers stored under All properties, another property, or before scoping existed (no stored
   scope: unknown, so withheld) are not shown to it. An unscoped request sees the history as before. The rewrite output still feeds retrieval and the
   `<resolved_query>` line, so the employee's own words about another property can still appear there; evidence remains filtered.
5. **Guest reply drafts** (`lib/shared/guest-reply.ts`): a draft never carries another property's rule. A scoped answer's draft keeps a claim only if its text and
   the subject of any quoted table row name no other property and its section's heading is not for properties excluding that one; an All-properties draft (a guest of
   unknown property) keeps a claim only if neither its text nor any quote names a property, its section heading is not property-specific, and the cited line carries no
   property-dependent value (exception clause, per-group value, "does not offer" row). Omitted claims are never edited; the draft says staff must review the source, and
   when nothing is safe no draft is offered. A cited section that could not be checked is treated as unsafe.
6. **Source cards and template cards** (`lib/rag/sourcescope.ts`, `/api/sources?property=`): the answer stores the property it was generated under
   (`property_scope` in the existing answer JSON; backward compatible, absent for All properties and for answers stored earlier). Cards request their
   sources with that stored property, never the currently selected one. For a scoped answer the full-section view is: *full* (nothing about other
   properties), *filtered* (table rows / bullets for other properties removed; every remaining line is byte-identical to the SOP, and the card says
   how many lines are not shown) or *disabled* (other-property content sits inside a shared line, a roster or a per-group value; the verified
   quotation stays, the expansion is removed and the card says the section contains information for other properties). Template cards use the same stored property. A template is not offered if its title or text names another property or if its section's own heading is for other
   properties; the card then says it is not shown for this property. Verified quotes, citation ids and section references are never altered.

Display views for the real corpus (eligible sections per property: full / filtered / disabled): Harbor Loft 65/10/9, Oak Street 68/10/7, Bellview
72/7/6, Riverside A 65/8/11, Riverside B 65/7/12.

## Evidence (no network)
`tests/unit/property-scope.test.ts`, `tests/unit/property-hardening.test.ts`, `tests/ui/property-selector.test.tsx`, `tests/ui/source-scope.test.tsx`,
all against the real SOP text: aliases on the actual lines; a retrieval case where a relevant eligible section ranked behind the excluded ones is
lost with the old list lengths and found with the adjusted ones; the SOP10#5, SOP02#5.2, SOP02#2 and SOP02#4.1 claims dropped/kept per property, and
valid global claims kept; byte-identical filtered views; the stored scope surviving sanitising and the handler; cards using the stored property.
`tests/unit/rewrite-scope.test.ts`, `tests/unit/guest-reply-safety.test.ts`, `tests/ui/template-scope.test.tsx`, `tests/ui/guest-reply-safety.test.tsx` cover the rewrite history,
the deposit and pet-policy tables in drafts, and template scoping.

## Strict other-property rule (stage 1, emergency B1 fix)
With a property selected, `otherPropertyReferences` (lib/rag/scope.ts) scans the ORIGINAL text, with nothing stripped (unlike `scopedMentions`, which
ignores exceptions and parentheticals), using the canonical property names and aliases. Any other property, in any position, rejects:
- a claim (its text or any quotation fragment): `d6:other_property`, the claim is dropped;
- a relationship source quotation: the source is dropped (a relationship needs two surviving sources);
- a not-covered quotation: dropped, the reason falls back to "absent" and no quotation is shown.
- a template claim: the card (title and body, read from the stored section) is checked like a quotation, so the Bellview-only P2 card is rejected for any other property and kept for Bellview.
`renderPlainText` (the persisted `messages.content`) also replaces a card that names another property with a fixed "not shown for this property" line when the pipeline outcome carries a property scope (defence in depth; the screen reads `answer`, not `content`).
A narrow claim and quotation about the selected property (or about all properties) still pass. With no property selected nothing changes.
A scope rejection triggers the existing single regeneration with the data-only line "property scope: this answer is for X only. Remove every
reference to any other property ... quote only the source span that applies to X or to all properties." The retry is verified by the same stage 1;
the final answer is only ever the verified survivors, so rejected text is never displayed. The disabled source card no longer calls a quotation
safe: it says a quotation is shown only if it passed the check that excludes other properties' names and details.

## Remaining limitations (isolation is NOT complete)
- **Implicit exclusions are not enforced.** SOP04#4 provider rows do not apply to Bellview (building-provided internet) but no written pattern says so;
  pet fees and rules (SOP08) are shown for pet-free properties; SOP01#6 "Otherwise". A test documents the SOP04#4 case.
- D6b judges one cited line against the three patterns; the strict rule below is what blocks merged claims and quotations.
- The strict rule rejects, it does not trim: a claim that can only be quoted with the other property's text in the same span (for example a
  table row with an "(Oak Street only)" parenthetical, or an exception clause) is dropped and must be re-quoted narrowly, otherwise the answer abstains.
  A bare "Riverside" is a group alias: it is accepted for Riverside A/B but flagged for any other selected property.
- The verifier and generation prompts do not know the selected property (a prompt change needs approval). The only guidance the model gets is the data-only regeneration feedback.
- G14 conflict handling is unchanged; a conflict resting on a rejected relationship source is not shown.
- Per-unit lines inside SOP03#3.4 (Unit A / Unit B spaces) and a bare "Riverside" are not separable.
- The SOP Library (`/api/sops`, `/api/sops/{docKey}`) applies the same display rules and is equally not access control. Its `property=all` view and `/api/sources` without `property` return full sections to any signed-in user.
- Source cards are a display filter, not access control: `/api/sources` without `property` still returns full sections to any signed-in user.
  Because "Riverside Lane" counts as a Riverside mention, SOP01#2's expansion is disabled for Riverside A/B (conservative).
- A question about another property is answered from shared sections under the "Answering for" label; no notice is shown.
- The property is stored with an answer only for answers produced after this change; the interface labels messages sent in the current tab.
- Retrieval quality with a property selected has not been evaluated with real embeddings or a model.
