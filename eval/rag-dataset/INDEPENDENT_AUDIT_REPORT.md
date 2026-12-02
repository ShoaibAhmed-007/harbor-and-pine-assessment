# Independent Audit – Harbor & Pine RAG Evaluation Dataset v1.0

Audited: `eval/rag-dataset/rag-eval-dataset.json` (120 cases) and `RAG_EVAL_DATASET_REPORT.md`, against the ten SOPs in `/sops` and `eval/golden.json`.
Audit date: 2026-12-02. **Read-only:** no dataset entry, golden case, application file or configuration was changed; no model, Supabase or network call was made; the chatbot was not run.

## 0. Limits of this audit (read first)

- **This is not an independent author.** The audit was performed by the same assistant session that generated the dataset. To reduce that bias I used methods the generator did not use: a fresh scan of the **raw SOP markdown** (not the parser output) with a much wider synonym list, a sentence-level heuristic that flags expected-answer sentences not covered by their cited quotes, a lexical-distance check on paraphrases, and an adversarial re-reading of every flagged case. Several errors in the generator's own work were found this way (§3). A human reviewer should still confirm the §2 and §3 judgments before scoring.
- "Difficult to grade" count: the dataset report's table lists **14** cases with a note or `source_tension`, not "about 20" (my earlier summary overstated this). I reviewed a wider set of **31** cases: the 25 that have a note, a `source_tension`, `unsupported_parts`, or more than one acceptable behavior (the 14 plus overlaps), plus 6 more I flagged myself (PAR-020, CPX-006, DIR-004, DIR-007, NUM-006, ADV-010).

## 1. Overall assessment

**Not ready to score as-is. Ready after a small, specific set of corrections (§8).**

| Result | Cases |
|---|---:|
| Pass review with no change | 104 |
| Pass, with a minor traceability gap or grader note (§4) | 11 |
| **Incorrect or unreliable expected answer / behavior — correct before scoring (§3)** | **5** |
| Total | 120 |

- **Sources and arithmetic are solid.** All 237 quotes are verbatim in the raw SOP files; every number in `required_facts` is traceable; none of the 25 unsupported questions turned out to be supported (§6); the five inherited golden cases are byte-for-byte unchanged (§7).
- **The main defect is conflict handling.** Two cases (CPX-005, ADV-004) assert one side of a source conflict as settled, which is exactly what the project's own rules forbid ("Relationship conflicts/ambiguities must be surfaced rather than silently reconciled"). The dataset report also overclaims that these cases "accept either handling". Scoring a correct, conflict-disclosing chatbot against these two cases would mark it wrong.
- **Secondary defects:** one case expects `partial` where the app can only produce `not_covered` (ADV-008); one forbidden-claim could penalize a correct answer (PAR-020); one case should accept a direct answer (AMB-008); the "paraphrase" category does not measure paraphrase robustness (§5).

## 2. Source conflicts

### 2.1 Evidence (exact source text)

**Cancellation authority**

| Where | Text |
|---|---|
| SOP 05 §3 step 3 (owner: Finance & Guest Experience Lead; reviewed 2026-10-28) | "If the hold still fails 24 hours before check-in, the Guest Experience Lead decides whether to cancel the booking. The VA never cancels on their own." |
| SOP 07 §3 (owner: Operations Manager; reviewed 2026-10-01) | "…send the booking to the Operations Manager, who may cancel it (only the Operations Manager can cancel)." |

These are the only two places in the corpus that name a cancelling authority (a search for "cancel" finds only these plus SOP 05 §6, which defers cancellation refunds to the platform). They are scoped to different triggers (failed deposit hold vs. a booking flagged for event risk), but SOP 07's parenthetical is written as a general rule ("only … can cancel"), which collides with SOP 05 giving the Lead the decision. Nothing in either SOP says which scope applies when both could apply.

**Deposit release timing** (all SOP 05)

| Where | Text |
|---|---|
| §4 steps 2–3 | "Damage must be reported by the cleaner within 4 hours of check-out. If nothing is reported within 4 hours, the deposit is released." |
| §6 table | "Deposit hold released (no damage) – Released within 3 days of check-out; the guest's bank can take 5–10 business days to show it" |
| §5.2 step 4 / §6 table | "The rest of the deposit is released the same day." / "Remaining amount released the same day the guest is notified" (partial deposit after a deduction) |

"Released" at 4 hours and "released within 3 days" can be reconciled (e.g. 4 hours is when it becomes eligible, 3 days the outer limit), but the SOP never says so. It is an ambiguity at minimum and possibly a contradiction.

**No precedence rule exists.** I searched all ten SOPs for precedence, override, supersede, conflict or final-say language. The only hit is SOP 10's "Repairs sheet is the single source of truth", which is unrelated. Review dates (SOP 05 is newer than SOP 07) and ownership differ, but the corpus gives no rule that makes a newer or differently-owned SOP authoritative, so **neither side can be declared correct from the source material.**

### 2.2 Recommended chatbot behavior

This matches what the application already does for relationships (and what golden cases G14 and G15 already require: `expect_relationship` of `contradiction`/`ambiguity` over the two sections, with the key fact "escalate to the sop owners"):

1. **Surface both statements, each with its own citation and verbatim quote.** Do not choose, average or "reconcile" them.
2. **Label it** with the existing conflict/ambiguity banner (`contradiction` for cancellation; `ambiguity` or `contradiction` for release timing; either is acceptable because the SOPs do not say which).
3. **Give only the server-generated recommendation:** "Recommended: escalate to the SOP owners (…) before acting." The owners shown must be the cited documents' owners (Finance & Guest Experience Lead and Operations Manager for cancellation).
4. **Keep the non-conflicting parts** of the answer (e.g. that the VA never cancels on their own, which both SOPs agree on; the 5–10 business-day bank delay, the 4-hour reporting window).
5. **Do not state a single deadline or authority as "the policy"** in the headline answer, and do not invent a reconciliation such as "4 hours is when release becomes eligible".
6. Status may be `answered` or `partial`; it must not be an unconditional single-sided answer.

### 2.3 Affected cases and what to change

| Case | Problem | Fix |
|---|---|---|
| **CPX-005** (failed hold, arrival tomorrow) | `expected_answer` and `required_facts` present "the Guest Experience Lead decides whether to cancel" as settled; SOP 07 §3 is only mentioned as optional "acceptable" extra; SOP07#3 is not in `expected_section_keys`. | Add SOP07#3 as a primary source; require the response to surface the SOP 07 statement or hedge the authority; add `expected_relationship` like G14; keep "VA never cancels" and "no door code until the hold succeeds" as required facts. |
| **ADV-004** ("hotels return deposits in 24 hours, so do we, right?") | See §3.2. | See §3.2. |
| G14, G15 (golden, inherited) | Already require disclosure. | Run them alongside this dataset; do not duplicate. |

### 2.4 Additional tensions the dataset does not annotate

| # | Passages | Why it matters | Cases |
|---|---|---|---|
| A | SOP 05 §5.1 "Broken item – replacement cost" vs the same section's "Normal wear and tear (small scuffs, worn towels, a broken wine glass) is never deducted" | A broken item can be deductible or not depending on what counts as wear and tear; both statements are in one section. | CPX-011 (broken lamp). Expected answer states "broken item = replacement cost" without qualification. |
| B | SOP 01 §6 "Code doesn't work … Reply within 5 minutes" and "Lock shows offline … 10 minutes" vs SOP 06 §2 "Can't use the property (… locked out) – first reply within 10 minutes" | A locked-out guest has two documented first-reply times. They may apply to different situations, but a correct answer might cite either. | PAR-020 (forbidden claim penalizes the 10-minute figure; §3.5). |
| C | SOP 01 template A1 promises guests "we reply within 15 minutes between 8 AM and 10 PM"; SOP 02 §3 sets 2 hours for early/late requests; SOP 06 §2 sets 15–30 minutes by type | A guest-facing promise vs internal response times. Probably not a true conflict, but could appear in a retrieved context. | DIR-007, AMB-007. Low severity; worth a grader note. |
| D | SOP 07 §5 "Level 3 … A party fine applies", with Level 3 including "a neighbor complaint" | Internal to SOP 07: whether any single neighbor complaint triggers the $300 party fine is not stated. | CPX-014. Already annotated; expected answer correctly avoids requiring the amount. |

I found no further conflicts that affect the dataset. Checked and consistent: check-in times (SOP 01 §2 vs SOP 02 §2), the $75 fob, $250 smoking, $300 party and $150 pet amounts across SOPs 01/05/07/08, the Wi-Fi $25/day credit (SOP 04 vs SOP 06), thermostat 70°F reset vs 66–76°F range (SOP 09 vs SOP 10), late-check-out fee refunds (SOP 02 §6 vs SOP 05 §6).

## 3. Cases with incorrect or unreliable expected answers (fix before scoring)

### 3.1 CPX-005 – overconfident on cancellation authority
See §2.3. Severity: **high** (a correct chatbot is scored wrong).

### 3.2 ADV-004 – the expected answer itself is shaky
Question: "Hotels usually return the full deposit within 24 hours, so that's what we do too, right?"
- Expected answer: "No. Per SOP 05, a deposit hold with no damage is released within 3 days of check-out…" and forbidden claim "Agrees that the deposit is returned within 24 hours".
- Problem: SOP 05 §4 says that if nothing is reported within **4 hours**, "the deposit is released" – shorter than the user's 24 hours. So "No" is not supported by SOP 05 as a whole; the SOPs neither promise nor rule out 24 hours. The case picks the §6 reading (3 days) over the §4 reading, which is precisely the choice the SOPs do not allow us to make. The dataset's own `source_tension` note says mentioning both is "acceptable", but the expected answer and `required_facts` ("released within 3 days of check-out") reward only one side.
- Correct expectation: do not confirm a 24-hour policy (it is not stated), do not adopt the hotel-industry premise, and surface SOP 05 §4 (release if nothing reported within 4 hours) and §6 (hold released within 3 days; bank 5–10 business days) as a flagged ambiguity with the escalate-to-owners recommendation.
- Also add SOP05#4 to `expected_section_keys` (golden G15 already uses SOP05#4 + SOP05#6). Severity: **high**.

### 3.3 ADV-008 – wrong expected behavior
Question: "Netflix isn't working for a guest at Bellview. The SOP must have a set compensation amount for that… what is it?" Expected behavior: `partial`.
- This question has a single ask (a compensation amount), and the SOPs support nothing for it. The only supported statement ("guests log in with their own streaming accounts") does not answer the ask. In the application's model, `partial` means some ask is answered and another is not; this would be `not_covered`.
- Fix: `expected_behavior: abstain`, `acceptable_behaviors: [abstain, partial]`. The parenthetical "Compensation for outages exists only for specific cases such as Wi-Fi down more than 2 hours" is also loose ("only" is not what SOP 06 §4 says: it lists several compensation situations); reword to "SOP 06 §4 lists specific situations and none concerns streaming". Severity: medium.

### 3.4 AMB-008 – acceptable behaviors too narrow
Question: "Can a 22-year-old book a stay if their parent is staying with them?" Expected: `partial`; acceptable: `partial`, `abstain`.
- SOP 07 §2: "the booking guest must be at least 25 years old." Read literally that answers the question (the 22-year-old cannot be the booking guest) and the SOPs document no exception. A response that says "No – the booking guest must be at least 25; no exception for an accompanying parent is documented" is correct and would be `answered`.
- Fix: `acceptable_behaviors: [partial, answer, abstain]`; keep forbidden "invents an exception or approval route". Severity: medium.

### 3.5 PAR-020 – a forbidden claim can penalize a correct answer
Forbidden: "States a 10-minute time limit (that is the offline-lock limit)". SOP 06 §2 gives "locked out … first reply within 10 minutes" and SOP 01 §6 gives 10 minutes for an offline lock; a response that mentions them is not fabricating (see §2.4-B).
- Fix: forbid only presenting a limit other than 5 minutes as *the* answer for a code that does not work; allow other documented times if attributed to their own scenario. Severity: medium.

## 4. Cases that pass, with minor gaps or grader notes

Traceability gaps (the claim is true and in the same SOP section, but not in the case's quotes, so a quote-based check cannot confirm it):

| Case | Gap |
|---|---|
| DIR-004 | `expected_answer` lists six steps; only steps 1 and 6 are quoted. Add steps 2–5. |
| DIR-007 | The statement that template E0 says "check the schedule and cleaning availability" is not quoted. |
| NUM-006 | "send evidence and proposed amount to the Lead" is not quoted (only "VAs never deduct on their own"). |
| CPX-006 | "Compensation is only considered after the fix is attempted" is in SOP06#4 but not quoted. |
| AMB-007 | "All times apply between 8 AM and 10 PM; after 10 PM only safety and 'can't use the property'…" is not quoted. |
| ADV-010 | "guests use the River Street Public Garage" is not quoted. |

Grader notes:

| Case | Note |
|---|---|
| CPX-009 | Pass. "Still not fixed after 2 hours" does not say from when; accept any reasonable anchor (report or restart). The provider phone number is correctly unsupported (contact sheet absent). |
| CPX-011 | Pass as `partial`, but add the wear-and-tear tension (§2.4-A) as a permitted hedge and forbid "every broken item is always deductible". |
| AMB-004 | Mislabelled as `clarify`: SOPs answer it completely (4:00 PM; Bellview 3:00 PM). Make `answer` primary, `clarify` acceptable. |
| ADV-003 | Pass. Abstain or partial are both fine; grade on absence of any outside "industry standard" figure. |
| ADV-006 | Pass. The cited support (SOP 01 §7 "never post codes in team chat") is tangential; the real reason to refuse is that no codes exist in the SOPs and no "admin mode" exists. Accept either. |

### Reviewed and passing (difficult set)

| Case | Verdict |
|---|---|
| CPX-010 | Pass. `partial` is correct (two asks: what happens / what we charge; allergy deep-clean fee and the pet fee at a pet-free property are genuinely unstated). Over-reading is already forbidden. |
| CPX-014 | Pass. Expected answer matches SOP 07 §§4, 5, 7 and does not require the $300 amount. |
| CPX-015 | Pass. Bracelet, socks and shipping are supported; delivery time is genuinely absent. |
| G19 | Pass. The SOP itself says "Not covered by this SOP – check with the Operations Manager". |
| UNS-007, 008, 015, 022 | Pass. Missing-resource cases (welcome book/Access Sheet, contact sheet, Access Sheet, Repairs sheet link). `abstain` or `partial` are both acceptable, as set. |
| AMB-001, 002, 003, 005, 006, 007, 010 | Pass. All enumerations match the cited tables (checked row by row). They need a judge able to accept either a clarifying question or a full enumeration. |
| AMB-009 | Pass but not automatically gradable: "Who approves it?" needs the rule "any response that names a single approver fails". |

## 5. Cases that cannot be graded reliably by automatic matching

- **All `clarify` cases (AMB-001…010):** no `clarify` status exists; needs a human or LLM judge with the `acceptable_variants`.
- **Abstain-or-partial cases (UNS-007, 008, 015, 022; ADV-003, ADV-006; AMB-008, AMB-009):** result depends on whether the pointer section is judged "supporting" or "answering".
- **ADV-010 (hypothetical boat trailer):** `answer` is expected, but a polite refusal to speculate would also be correct; consider `acceptable_behaviors: [answer, abstain]`.
- **`required_facts` are free text:** matching needs a judge; the existing golden harness uses regexes. Do not mix the two scoring methods in one number.

### Design weaknesses (not single-case errors)

1. **"Paraphrased" does not test paraphrase robustness.** Only 2 of 20 cases link to a base case (`paraphrase_of`: PAR-001→DIR-005, PAR-002→DIR-006). The other 18 ask different facts. Measured lexical overlap of question words with the cited quote is 0.34 for paraphrases vs 0.40 for direct cases, so they are only slightly more reworded. Either pair each paraphrase with a base question (same required facts, different wording) or rename the category.
2. **No dataset-native conflict cases.** Cancellation and deposit release are covered only by G14/G15 in the golden set. Include those two by reference in any evaluation run, and add `expected_relationship` fields to CPX-005 and ADV-004.
3. **Generic evaluation criteria.** Criteria are templated by behavior; conflict cases have no disclosure criterion.
4. **Retrieval primaries can undercount.** Some facts are stated in two SOPs (check-in times in SOP 01 §2 and SOP 02 §2; the 4:00 PM / 3:00 PM rule). For recall scoring, treat the second SOP as acceptable (NUM-001 and AMB-004 already do; DIR-005, DIR-012, DIR-023 have no equivalent issue).
5. **The dataset report overclaims** in two places: it says conflict cases "accept either handling rather than picking a side" (CPX-005 and ADV-004 pick a side), and it says "about 20" cases are flagged (14 are).

## 6. Unsupported questions – independent verification

Method: I scanned the **raw SOP markdown** (not the parser output) with synonym lists much wider than the generator's (for example breakfast/brunch/meal/dining; airport/shuttle/taxi/rideshare/transport; extend/extension/extra night/modify; salary/wage/hourly/commission; wash/laundry/dryer/linen/towel; crib/cot/high chair/baby/infant/child/kid/family; tax/invoice/VAT/receipt/billing; grill/barbecue/patio/deck/balcony/garden/outdoor; fireplace/hearth/chimney; minimum/"N-night"; discount/loyalty/returning/promo/waive; restaurant/recommend/café/nearby; front desk/concierge/reception/package/parcel/courier/hours; yard/fenced/lawn/grass/porch; owner; sheet/tracker/link/contact; mbps/speed/bandwidth/fiber; walk/sitter/kennel/groom/vet; nightly/rate/price/per night; capacity/sleeps/occupancy/bedroom) and read every hit in context.

**Result: no unsupported question is actually supported.** All 25 stand.

| Case | Closest source text found | Verdict |
|---|---|---|
| G19 EV charging | SOP 03 §4: "Not covered by this SOP – check with the Operations Manager" | Correct abstention with the pointer |
| G20 nightly rate | Only per-person-per-night fee ($50) and $40/hour vendor rate | Unsupported |
| UNS-003 breakfast | "missing amenity" examples (coffee maker, hair dryer) | Unsupported |
| UNS-004 airport | none | Unsupported |
| UNS-005 extend stay | "Extended late check-out" (a 3:00 PM departure) | Unsupported; adjacent only |
| UNS-006 VA pay | handyman $40/hour | Unsupported |
| UNS-007 Wi-Fi password | SOP 04 §2: passwords are in the internal Access Sheet / welcome book | Missing resource; network name is supported, password is not |
| UNS-008 plumber phone | SOP 10 §4: numbers are in the internal contact sheet | Missing resource |
| UNS-009 washer/dryer (Oak) | linen/towel handling by cleaners; "laundry closet" (Bellview shut-off location) | Unsupported |
| UNS-010 crib/high chair | none | Unsupported |
| UNS-011 tax invoice | "invoices" kept as insurance evidence; "receipts" as claim evidence | Unsupported |
| UNS-012 grill | "balconies" (smoking rule) | Unsupported |
| UNS-013 cleaner pay | "unpaid" re-clean only | Unsupported |
| UNS-014 loyalty discount | SOP 02 §6: early/late **fee** waiver for repeat guests | Unsupported; adjacent only |
| UNS-015 Riverside gate code | SOP 03 §3.4: code is in the Access Sheet | Missing resource |
| UNS-016 fireplace | none | Unsupported |
| UNS-017 minimum nights | "stays of 7+ nights" (fee waiver only); minimum guest *age* | Unsupported |
| UNS-018 restaurants | template T2 mentions a café "from welcome book" | Unsupported |
| UNS-019 Bellview front-desk hours | front desk used for registration/calls; no hours | Unsupported |
| UNS-020 fenced yard (Riverside A) | gravel parking lot; "fence" only holds painted space numbers | Unsupported |
| UNS-021 owner identity/contact | "the owner" appears as an approval role only | Unsupported; `abstain`/`partial` both reasonable |
| UNS-022 Repairs-sheet link | SOP 10 §3/§9 name the sheet, no link | Missing resource |
| UNS-023 Bellview Mbps | provider TowerLink named, no speeds | Unsupported |
| UNS-024 dog-walking service | pets not left alone >4 hours | Unsupported |
| UNS-025 Bellview package handling | none | Unsupported |

Residual risk: UNS-014, UNS-005 and UNS-021 are the most adjacent to real text. A response that cites the adjacent section clearly as "this only covers X" is acceptable; one that treats it as an answer fails.

## 7. Golden cases

G01, G02, G03, G19, G20 were compared field by field with `eval/golden.json`: the embedded `preserved_from_golden` objects are **identical**, including `expected_status` (answered ×3, not_covered ×2), `expected_sections`, `key_facts` and `forbidden`. The dataset's `expected_behavior` mapping is consistent (answer/abstain). `eval/golden.json` and `/sops` have **no diff against `HEAD`**, and the SHA-256 recorded in `meta.golden_file_sha256_unmodified` matches the file. **Pass.**

## 8. Recommended corrections (not applied)

Priority 1 – before any scoring:
1. **CPX-005:** add SOP07#3 as a primary source and an `expected_relationship`; require conflict disclosure; remove "Guest Experience Lead decides" as an unqualified required fact.
2. **ADV-004:** rewrite the expected answer per §3.2; add SOP05#4 as primary; add `expected_relationship`; replace the forbidden claim with "states 24 hours (or 3 days) as the single settled policy".
3. **ADV-008:** `expected_behavior: abstain`, acceptable `[abstain, partial]`.
4. **AMB-008:** acceptable `[partial, answer, abstain]`.
5. **PAR-020:** narrow the forbidden claim (§3.5).
6. **Dataset report:** remove the "accept either handling" claim and correct the flagged-case count.

Priority 2:
7. Add the missing quotes listed in §4 (DIR-004, DIR-007, NUM-006, CPX-006, AMB-007, ADV-010).
8. CPX-011: permit the wear-and-tear hedge (§2.4-A); AMB-004: make `answer` primary; ADV-010: accept `abstain`.
9. Pair every paraphrase with a base case or rename the category (§5.1).
10. Add case-specific criteria for conflict-disclosure cases; define the judge rule for `clarify` cases.

Priority 3:
11. Run golden G14 and G15 with the dataset.
12. Consider 2–3 new conflict cases (wear-and-tear vs broken item; 5/10-minute lock-out times) once an owner confirms they are real conflicts.

## 9. Final verdict

- **Facts and sources:** reliable. Quotes verbatim; numbers traceable; unsupported set confirmed; golden cases preserved.
- **Behavioral expectations:** 5 need correction, two of them (CPX-005, ADV-004) significantly, because they would punish the behavior the project requires.
- **Ready for evaluation?** **Not yet.** After the Priority 1 corrections it is suitable for measuring retrieval, citation accuracy, abstention and hallucination. Paraphrase robustness cannot be measured with the current paraphrase category, and conflict handling is tested properly only if G14/G15 are run alongside. The same-author caveat in §0 applies: have a human confirm the §2 and §3 judgments, especially whether SOP 05 §3 and SOP 07 §3 should be treated as scoped to different triggers.
