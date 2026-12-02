# Functional completion report

**Two passes are recorded here. Pass 2 (this section, after pilot V2) comes first; pass 1 (after the first pilot) follows unchanged below.**

---

# Pass 2: fixes after the second live pilot (`PILOT_RESULTS_V2.md`)

Date: 2026-12-02. Scope: application code and offline tests only. **No OpenAI or Supabase call, no migration, no production access, no commit/push/deploy; SPEC.md, the golden cases and the evaluation dataset are unchanged; no UI was redesigned.**

**Read first:** every fix is verified only with scripted models and real SOP text. **None has been re-measured with the real models.** **NUM-006 was not live-assessed** (its V2 request timed out with no answer), so nothing is claimed about it.

## 2.1 Fixes (decisions F7–F11 in `docs/DECISIONS.md`)

| Priority | Defect (V2) | Fix | Files |
|---|---|---|---|
| **1** Property-scope regression | CPX-003 PASS→FAIL (the $75 pet fee and the pet rules were dropped), NUM-001 extra regeneration; both reproduced offline: a quote naming another property in an exception (`(Oak Street only)`), or a question comparing properties | A property name scopes a claim only when the claim is **about** it: parentheses and exceptions ("Oak Street only", "except …", "other than …") are ignored; only a quote's **subject** counts (first table cell, else the fragment); questions that compare or enumerate properties ("compared with the other properties", "which properties", "versus", "differ") are not checked. A Bellview-only rule is still dropped for Riverside Duplex A; a sibling property still counts as different | `lib/rag/scope.ts` |
| **2** Numerical conflict (G15) | 4 hours (SOP05 §4) vs 3 days (SOP05 §6) was typed `complementary`, no escalation | **Narrow rule** (not "any different number"): same dimension, no equal value after unit conversion, ≥2 shared non-unit content words (≥40% of the shorter side), no sequence cue, no property named. (a) A `complementary` relationship over such sources is shown as an **ambiguity** with the escalation recommendation; (b) two such claims with no relationship are a probe candidate for the single existing regeneration. Never chooses a timeline, invents precedence or creates a relationship itself | `lib/rag/conflicts.ts`, `lib/rag/quantities.ts` (new), `lib/rag/verify.ts`, `lib/rag/pipeline.ts`, `lib/rag/entailment.ts` |
| **3** Completeness (G03, CPX-013) | the second-car rule and the 10%-of-one-night row were still missing | **Omission probe**: a continuation sentence of the same line (shares a word with the claim, states a quantity or a limiting word) or the table row for the opposite case (same first cell except a negation) is offered to the model through the single regeneration ("if the ask needs it, add a claim; otherwise ignore"). A probe-only regeneration replaces the first answer only if it quotes what was pointed at and settles at least as many asks. No unrelated detail is forced | `lib/rag/completeness.ts` (new), `lib/rag/pipeline.ts`, `lib/rag/regenerate.ts` |
| 3 | NUM-006 approval rule | **Reviewed, not changed** (it lives in another section; forcing cross-section neighbours would add unrelated detail). Not live-assessed | – |
| **4** G14 presentation | a one-sided claim before the conflict; "the VA never cancels" missing | The SOP05 side now carries the restriction that follows it in the same line (verbatim, appended in line order, only if it still verifies); claims that merely restate a side are shown **once**, in the conflict block (superseded, logged), so no side is the "answer" before the conflict; both owners are named in the fixed recommendation; an ask answered by a conflict is not "lost" | `lib/rag/verify.ts`, `lib/rag/regenerate.ts` |

Safeguards not weakened: stage-1 D1–D5 and D6 (narrowed, not removed); every quote is still verified line-bounded against its section (including the appended restriction); entailment still runs on every attempt; one regeneration per tier; a probe can never replace an answer with a worse one; no answer or citation is hard-coded for any case.

## 2.2 Tests

New `tests/unit/functional-fixes-v2.test.ts` (33 tests, real SOP text, scripted models):
- **Property scope:** CPX-003 pet-fee claim kept with the Oak Street exception, end to end (deposit, fee, limits and rules kept, the Bellview leash rule dropped); NUM-001 comparison question; comparison/enumeration cues; exception mentions; CPX-009 Bellview-only rule still dropped and accepted for Bellview; sibling properties; property-neutral claims.
- **Numerical conflicts:** dimension conversion (24 hours = 1 day); the G15 pair flagged; not flagged for the same value, different events, one shared word, sequence cues, no common dimension, property-specific values, or genuinely complementary pairs (the same $25 credit in SOP04 and SOP06; $18/24 h vs $12/day); `complementary` retyped to ambiguity with both quotes, both citations and the recommendation, no winner named; ambiguity/contradiction keep their type; probe candidate without a relationship (feedback quotes both, decides nothing); G15 through the pipeline (probe, replaced; kept first if the second does not report a conflict; complementary typed → ambiguity without a second call).
- **Completeness:** sentence splitting; G03 continuation candidate; no candidate when already quoted, for a one-sentence line, or for a neighbour without a quantity or limiting word; CPX-013 complement row; no complement for rows that differ by more than a negation; G03 and CPX-013 through the pipeline (replaced; and G03 kept first when the model does not need it); NUM-006 neighbour not proposed.
- **G14 presentation:** restriction appended verbatim and in order; restating claims shown once; a different-quote claim stays; other asks and complementary relationships untouched; end to end with both owners and no precedence wording.

Changed existing tests (intended): `tests/unit/functional-fixes.test.ts` (conflict presentation), `rag-m2-pipeline.test.ts` (claims restating a conflict side are shown once; probe reasons may add `possible_omission`), `rag-shadow.test.ts` (superseded restating claims), `chat-render.test.ts` (the restriction is rendered with its side).

| Check | Result |
|---|---|
| `npx vitest run --project unit` | **PASS 941/941** (908 before this pass; +33) |
| `npx vitest run --project ui` | PASS 96/96 |
| `npm run typecheck` | PASS |
| `npx eslint lib tests/unit` | PASS (0 problems) |
| `npm run build` | PASS |
| Pre-existing failures | none observed |
| Regressions | none (the changed tests above are intentional behavior changes) |
| Integration / RLS projects (need a database) | NOT RUN (outside authorization) |
| Live pipeline against real models | NOT RUN |

## 2.3 Remaining limitations
1. **Nothing here is re-measured live.** G14, G15, G03, CPX-013, CPX-003 and NUM-001 need a new, separately approved live run. **NUM-006 is not live-assessed** (V2 timeout).
2. **Probes cost latency.** The omission probe would offer a continuation on about 24 of 82 multi-sentence prose lines (8% of 295 prose lines) when only the first sentence is quoted, so more answers will use a regeneration (2 extra provider calls, several seconds). A probe never makes an answer worse, but it can make it slower.
3. **Probes only offer; the model decides.** If the model ignores the note, the first answer stands (e.g. G03 without the second-car rule). Completeness is therefore improved, not guaranteed.
4. **The numerical-conflict rule is deliberately narrow** (≥2 shared event words, no sequence cue, no property named): a real conflict phrased with few shared words, or containing "after"/"before", is not flagged. The H4 lock-out times can be flagged when both appear; that is an unresolved owner question, so it is acceptable.
5. **Restating claims are removed from the standalone list** when a conflict is reported; their facts remain in the conflict block's quotes. A consumer that reads only `answer.claims` will see no claim for a conflicted ask (the UI already renders conflicts first).
6. Open owner decisions H1–H11 are unchanged: the code discloses conflicts, it never decides them.
7. From before: the 40 pilot conversations remain in the dev project; production migration 5 was never confirmed.

## 2.4 Readiness
- **Ready to move to UI work: yes.** The API contract and the answer shape are unchanged, the UI already renders conflict blocks before claims, and the offline behavior is stable (941 unit, 96 UI tests, typecheck, lint, build). Caveat: UI work does not validate functional behavior with the real models; keep the live re-run on the list.
- **Deployment readiness: no.** The V2 blockers are addressed in code and tests only. Before deployment: an approved live re-run of the 20 pilot cases (≤20 chat requests, ≤160 provider requests, dev only) to confirm CPX-003, NUM-001, G14, G15, G03, CPX-013 and to assess NUM-006; confirm migration 5 on the production project; complete `docs/DEPLOYMENT_CHECKLIST.md`; owner decisions on H1/H2 if a single policy is wanted.

---

# Pass 1: fixes after the first live pilot (unchanged)

Date: 2026-12-02. Evidence: `eval/rag-dataset/PILOT_RESULTS.md` (20 questions against the development project with real models; 8 PASS, 7 PASS\*, 5 FAIL).
Scope of this task: application code and offline tests only. **No live model, OpenAI or Supabase call was made, no migration was applied, nothing was committed, pushed or deployed, and the dataset, golden cases and pilot results were not changed.**

**Read first:** every fix below is verified only with scripted models and real SOP text. Whether the real model now behaves correctly (for example reports the G14 conflict) has **not** been re-measured; that needs a separately approved live re-run.

## 1. Fixes

| # | Problem (pilot) | Root cause found | Fix | Files |
|---|---|---|---|---|
| P3 | G19: the SOP03 "Not covered by this SOP" pointer was lost; G15 lost a relationship source | D2 rejected any table row quoted without its header (`d2:table_header_missing`); the model usually quotes the row alone (the documented limitation) | A complete data row quoted without its table's header now gets the **header row copied verbatim from the stored section** before D2 runs. A partial row, text not in the section, a row from another section's table, and a repair that would exceed 4 fragments still fail exactly as before | `lib/rag/tables.ts` (new), `lib/rag/verify.ts` |
| P1a | G15: the relationship was dropped (`relationship_source:d2`, `fewer_than_two_sections`) while both claims survived, so the conflict was unflagged | A relationship needs two verified sources; one of the model's source quotes failed | If a claim of the same ask from the same section survived stage 1, its **already verified quote** stands in for the failed source (logged `salvaged_from_claim`). With no such claim the source is still dropped. Stage 2 still judges `type_ok` | `lib/rag/verify.ts` |
| P1b | G14: the model stated one side (OM) and never mentioned the Guest Experience Lead statement it had retrieved (rank 4); nothing was dropped | Model omission, no server-side check | **Conflict probe**: after attempt 1, a verified claim that names an actor is compared with the lines of the *other* retrieved sections; a line naming a *different* actor with ≥60% shared content words is a candidate. A candidate triggers the existing single regeneration (`possible_conflict`) with feedback that quotes the other section and asks the model to report a contradiction/ambiguity if the sections differ. The server **never chooses a side, invents precedence or creates a relationship itself**; the second attempt replaces the first only if it reports more non-complementary relationships and settles at least as many asks | `lib/rag/conflicts.ts` (new), `lib/rag/pipeline.ts`, `lib/rag/regenerate.ts` |
| P1c | Models must explain the conflict and recommend escalation | – | Unchanged and verified end to end: a kept relationship carries the fixed recommendation "escalate to the SOP owners (…)" naming the owners of the cited documents (G14: Operations Manager and Finance & Guest Experience Lead; G15: Finance & Guest Experience Lead) | tests |
| P2 | ADV-005: the correct claim "$75 per stay" was dropped four times (`answers_ask = false`) and the system abstained; PAR-006 lost half of a conditional answer | The verifier read `answers_ask` as "affirms the question's wording" | Verifier prompt now says a **correction** of a value the question asserts answers the ask. Plus a deterministic rule: a claim the verifier found **supported** but not answering is kept only if it shares ≥2 content words with the ask and states, for the same unit (money, %, hours, days …), a **different value from the one in the question and never the asked value**. Partial/unsupported claims are never rescued; the verifier's flag stays in the log and the private reason records why it was kept. Generation prompt: correct leading questions with the documented value; give each documented branch of a conditional answer as its own claim | `lib/rag/entailment.ts`, `lib/rag/verifier.ts`, `lib/rag/prompt.ts` |
| P4 | CPX-009: a Bellview-only rule was shown for Riverside Duplex A | Nothing carried property scope into verification | New check **D6 (property scope)**: property names are learned from the corpus's tables whose header cell is "Property" (cached with the D3 masks). A claim is dropped (`d6:property_scope`) only when the question names a property, the claim (text or quote) names one, and none matches. Property-neutral claims, claims for the asked property (including "A and B" forms), and questions that name no property (enumerations, comparisons) are unaffected | `lib/rag/scope.ts` (new), `lib/rag/masks.ts`, `lib/rag/verify.ts`, `lib/rag/pipeline.ts` |
| P5 | G03, CPX-013, NUM-006, AMB-002: correct but incomplete | Conservative single-claim answers | Generation prompt: answer every part of each ask; for may/approve/offer/charge/deduct questions include limits, amounts and approval rules in the same row/sentence/list item; include each table row the ask needs; **do not add facts that no ask needs**. Prompt-level only (not verifiable offline) | `lib/rag/prompt.ts` |

Decisions are recorded in `docs/DECISIONS.md` (F1–F6) and the README limitations note. `SPEC.md` was not edited. The table-header completion changes the documented "table rows without a header are dropped" limitation; the stored and displayed quote is still verbatim source text.

Safeguards that were **not** weakened: stage-1 checks D1–D5 unchanged; quotes are still verified line-bounded against the cited section; entailment still runs on every attempt and an error is still an error turn; a supported-but-irrelevant claim is still dropped; the regeneration limit is still one per tier; no citation or answer text is generated or hard-coded for any case.

## 2. Tests

New: `tests/unit/functional-fixes.test.ts` (34 tests, real SOP text, scripted models, no network):
- **Table evidence:** header completion; no completion for partial rows, wrong-section rows or when it would exceed 4 fragments; **G19** pointer survives and is cited; changed value still fails; G15 relationship source accepted.
- **Conflicts:** role detection; the G14 candidate is found and quoted verbatim without choosing a side; no candidate for an unrelated section, same actor, no actor, or an already linked pair; **G14 end to end** (one regeneration, both claims cited, contradiction kept, owners and recommendation, status answered); a conflict-triggered regeneration that does not report the conflict never replaces the first answer; no regeneration without a competing section; a verifier `type_ok = false` still removes the relationship; **G15** relationship salvage and end to end; a source with no verified claim is still dropped.
- **Corrections:** quantity extraction; positive and negative premise-correction cases; `applyEntailment` rescues only a supported correction (partial/unsupported/unrelated still dropped); **ADV-005** end to end (answered, header completed, one call); unsupported correction still dropped; **PAR-006** both branches survive; prompt wording.
- **Property scope:** names learned from the real corpus (exactly the five properties); matching and mismatching properties, siblings, "A and B", neutral claims, no-property questions, no scope; **CPX-009** wrong-property claim dropped and property-neutral claim kept; Bellview kept for a Bellview question; pipeline path.
- **Completeness:** prompt guidance present and generic; a multi-row answer keeps both rows.

Existing tests changed (intended, they encoded the old limitation): two tests in `tests/unit/rag-verify.test.ts` now expect a complete header-less table row to be accepted with the source header, while a partial row is still dropped.

| Check | Result |
|---|---|
| `npx vitest run --project unit` | **PASS 908/908** (baseline before changes 873/873; +34 new, +1 split test) |
| `npx vitest run --project ui` | PASS 96/96 |
| `npm run typecheck` | PASS |
| `npx eslint lib tests/unit` | PASS (0 errors, 0 warnings after removing one unused import) |
| `npm run build` | PASS |
| Pre-existing failures | none observed |
| Regressions | none (the two changed tests are intended) |
| Integration / RLS projects (need a database) | NOT RUN (outside this task's authorization) |
| Live pipeline against real models | NOT RUN (needs approval) |

## 3. Priority 5 – dataset expectations that look over-specified (reported, not changed)
- **G03** (golden key facts `$12/day`, `public lot`): the question asks how many cars; the second-car rule is in the same list item, so the new guidance should usually include it, but a correct "one car per booking" answers the ask.
- **NUM-006** (approval rule "VAs never deduct on their own"): the question asks what can be deducted; the approval rule is in a different section (SOP05#5.2), so the same-row guidance does not force it. Debatable: it is relevant to a VA, but not asked.
- **PAR-013** (no proof/certificates; only two permitted questions) and **NUM-012** (standard clean 3 hours): not asked.
- **CPX-013** (the 10%-of-one-night row) and **AMB-002** (size/number limits in the same table row): genuinely needed by the questions, not over-specified.
- **PAR-006**: expected `answered` is debatable (whether the guest saw the instructions is unknown).

## 4. Remaining blockers and limits
1. **No live confirmation.** G14, ADV-005, PAR-006, CPX-009 and the completeness cases all depend on real-model behavior after the prompt and probe changes. Re-run the same 20 pilot cases (new approval needed) to measure it.
2. **The conflict probe finds actor conflicts only** (a claim naming one actor vs a line naming another). Quantity conflicts such as G15 depend on the model reporting a relationship, which salvage then protects; if the model reports none, nothing flags it. There is deliberately no server-created conflict.
3. **Probe cost:** a candidate adds one regeneration (answer + entailment call). Per-turn model calls stay within the existing bound; false-positive candidates cost latency, never a wrong answer (a conflict-only regeneration is discarded unless it reports more relationships).
4. **Correction rescue covers quantity corrections only.** A non-numeric false premise ("Priya approves, right?") still relies on the verifier prompt.
5. **D6 depends on "Property" tables in the corpus** to learn names; a corpus without them gets no property check (it fails open, never closed).
6. **PAR-006-type answers** can still lose a branch if the verifier calls a claim `partial` because the claim text adds scope; the prompt now asks for per-branch claims, unverified live.
7. **Completeness (P5) is prompt-level.** It cannot be proven offline.
8. **Open owner decisions** (H1–H11 in the dataset report) remain: the pipeline now discloses H1/H2-type conflicts when the model reports them, but which statement is correct is not decided and is not decided by the code.
9. Unresolved from before this task: the 20 pilot conversations remain in the dev project; production migration 5 (`verification_reasons`) presence was never confirmed.

## 5. Deployment readiness
**Not ready to claim.** Offline checks pass (unit, UI, typecheck, lint, build), but the three most serious pilot failures (G14 one-sided answer, G15 unflagged conflict, ADV-005 false abstention) are only addressed in code and tests, not re-measured with the real models. Before deployment: (1) approved live re-run of the 20 pilot cases (≤20 chat requests, ≤160 provider requests, dev only), (2) confirm migration 5 on the production project, (3) the Vercel steps in `docs/DEPLOYMENT_CHECKLIST.md`, (4) owner decisions on H1/H2 if a single policy is wanted.
