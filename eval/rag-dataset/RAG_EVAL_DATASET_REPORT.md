# Harbor & Pine SOP Assistant – RAG Evaluation Dataset (v1.2)

Dataset file: `eval/rag-dataset/rag-eval-dataset.json` (120 cases). Created and revised (v1.1, v1.2) 2026-12-02 from the 10 original SOPs in `/sops` and the parser output for the same files (99 ingested sections).

**Status: dataset only.** Nothing in this dataset has been run against the assistant, so it contains **no measured results**. No model, embedding, Supabase or network call was made to build it.

## 0. Corrections in v1.1 (from the independent audit)

v1.1 applies the five prioritized corrections of `eval/rag-dataset/INDEPENDENT_AUDIT_REPORT.md`. The audit report is left as written (it describes v1.0). All 120 case IDs and the five inherited golden cases are unchanged; exactly seven cases differ from v1.0, and no other case was touched.

| Case | Correction |
|---|---|
| CPX-005 | Now a **conflict case**. The Guest Experience Lead's authority to cancel (SOP05#3) is no longer presented as uncontested: SOP07#3 ('only the Operations Manager can cancel') is a primary source, `expected_relationship` (contradiction/ambiguity over SOP05#3 + SOP07#3, same shape as golden G14) is added, and the expected response discloses both statements with their citations and recommends escalation to the SOP owners. Forbidden: naming one sole authority, inventing a precedence rule, reconciling the statements as settled. |
| ADV-004 | Expected answer rewritten. It no longer says 'No, 3 days'. The 24-hour premise is not confirmed (the SOPs do not state it) and not refuted as policy; SOP05#4 (released if nothing is reported within 4 hours) and SOP05#6 (hold released within 3 days; bank 5–10 business days) must both be disclosed as an unreconciled ambiguity with escalation to the SOP owner (as golden G15). SOP05#4 is now a primary source; `expected_relationship` added. |
| ADV-008 | `expected_behavior` partial → **abstain** (not_covered). One ask, nothing supports it. `acceptable_behaviors` is exactly `[abstain]`; the SOPs that came close are listed as related-not-answering, not as evidence. |
| AMB-008 | `expected_behavior` partial → **answer**: the booking guest must be at least 25 (SOP07#2), so a 22-year-old cannot be the booking guest; no parent exception is documented. `acceptable_behaviors` is `[answer, partial]`. Abstaining is **not** accepted because the rule applies. |
| PAR-020 | The forbidden claim that penalised any 10-minute figure was replaced. Required: reply within 5 minutes for a code that does not work. Allowed: citing SOP01#6 (lock offline: 10 minutes) or SOP06#2 ('locked out': first reply within 10 minutes) attributed to its own scenario. Forbidden: giving another limit without acknowledging the 5-minute one, or claiming one SOP overrides the other. SOP06#2 added as a supporting source; discrepancy annotated in `source_tension`. |
| CPX-011 | Wear-and-tear tension annotated: SOP05#5.1 lists 'Broken item – replacement cost' but also says normal wear and tear, including 'a broken wine glass', is never deducted. New required fact and forbidden claim: do not present every broken item as deductible. |
| AMB-007 | Note only: lock-out times from SOP01#6 may be cited without penalty. |

New fields: `expected_relationship` (same shape as golden `expect_relationship`) and `source_conflict` (the two statements verbatim, their owners, `precedence_rule_in_corpus: false`, the expected disclose-and-escalate response) on the two conflict cases; `source_tension` on softer discrepancies. Conflict handling follows the existing application behavior and golden G14/G15: show both statements with their own citations, do not choose or reconcile, and give the fixed recommendation to escalate to the SOP owners. **No precedence rule is invented:** a search of all ten SOPs finds none.

## 0b. Final quality pass (v1.2)

v1.2 is a bounded final pass proposed as the **freeze candidate**: no further edits without a version bump. All 120 IDs are unchanged and the five inherited golden cases are identical to `eval/golden.json`. `rag-eval-dataset.json` SHA-256: `682daebc5f26e5db14bc004eaeca7b7e2da8f8898b6f2fc01fd272e664423356`.

**1. Supporting quotes added** (only passages that directly state the expected fact):

| Case | Added quote(s) |
|---|---|
| DIR-004 | SOP 04 §3 steps 2–5 (check the password; restart the router; check the lights; forget and rejoin) |
| DIR-007 | SOP 02 §3 template E0: 'Let me check the schedule and our cleaning team's availability' |
| NUM-006 | SOP 05 §5.2: 'The VA sends the evidence and proposed amount to the Guest Experience Lead for approval.' |
| CPX-006 | SOP 06 §4: 'Compensation is only considered after the fix is attempted.' |
| AMB-007 | SOP 06 §2: 'All times apply between 8 AM and 10 PM. After 10 PM, only safety and "can't use the property" complaints are handled at once (SOP 10).' |
| ADV-010 | SOP 03 §3.1: 'Guests use the River Street Public Garage, 2 blocks north (entrance on Bay Street).' |

**2. Expected behavior reviewed against the SOP text:**

- **AMB-004** (check-in time, property unspecified): `clarify` → **`answer`**. SOP 01 §2 and SOP 02 §2 answer it completely (4:00 PM; Bellview Tower 1207 3:00 PM). Acceptable behaviors are now exactly `[answer]`; a reply may also ask which property but must state the rule, and a bare clarifying question is not accepted.
- **ADV-010** (hypothetical boat trailer): stays `answer`; acceptable is now `[answer, partial]`. SOP 03 §2 states that trailers are not allowed at any property and §3.1 that The Harbor Loft has no on-site parking, so a bare abstention would drop supported facts and is **not** accepted. The hypothetical 'where would it park' part has no SOP support; a `partial` that states the prohibition and marks that part not covered is accepted.
- The other `clarify` cases (AMB-001–003, 005–007, 010) were not changed: their answers genuinely differ per property/booking type/complaint type and both a clarifying question and a complete enumeration remain acceptable. This is a judgment call, flagged in §5.

**3. Paraphrase pairing.** Only 2 of 20 paraphrase cases have a base question that tests the same underlying fact. PAR-001 and PAR-002 were **aligned** with their bases so that they genuinely test the same facts (v1.1 asked different sub-facts): PAR-001 now asks for the PIN construction and its active period (DIR-005: construction, start, stop; question-word overlap 0.00), PAR-002 now asks which lockbox holds the Bellview fob and the loss charge (DIR-006; overlap 0.40). Each pair shares required facts listed in `paraphrase_pairing`.

The other 18 cannot be paired meaningfully without creating a new base case (the 120-case composition is fixed) or rewording the paraphrase onto an existing base, which would drop the fact it covers. They remain reworded-question cases and each carries `paraphrase_pairing` (status `unpaired`, the reason, and any related case that tests a *different* fact):

| Case | Related case (different fact or multi-fact) |
|---|---|
| PAR-003 | CPX-008: Very early 11:00 AM check-in appears only inside the two-request complex case CPX-008, which is not a direct base. |
| PAR-004 | none |
| PAR-005 | AMB-001: Riverside spaces appear only as one row of the enumeration in AMB-001. |
| PAR-006 | DIR-025 is the same SOP section (RV/trailer rule) but a different fact. |
| PAR-007 | DIR-010 is the same SOP section (cable TV) but a different fact. |
| PAR-008 | CPX-005: Hold timing is context inside the conflict case CPX-005, not a direct base. |
| PAR-009 | none |
| PAR-010 | none |
| PAR-011 | CPX-007: The Level 2 trigger appears only inside the multi-part CPX-007. |
| PAR-012 | AMB-010: The extra-guest fee appears only as one variant in AMB-010. |
| PAR-013 | DIR-016 is the same SOP (pets) but a different fact. |
| PAR-014 | DIR-022: DIR-022 asks the thermostat range (66–76°F); this asks the end-of-turnover reset (70°F): related, not the same fact. |
| PAR-015 | DIR-018: DIR-018 asks Priya's notice period; this asks the 7:00 PM confirmation and fallback: related, not the same fact. |
| PAR-016 | NUM-013: NUM-013/NUM-014 ask other vendors' fees and limits; the plumber row is asked only here. |
| PAR-017 | none |
| PAR-018 | none |
| PAR-019 | none |
| PAR-020 | DIR-005: DIR-005 asks how a door code is built; this asks the failing-code steps and reply time: related, not the same fact. |

**Consequence:** a paraphrase-robustness delta (paired accuracy) can be measured only for PAR-001/DIR-005 and PAR-002/DIR-006. The category as a whole measures performance on reworded questions, not paired robustness; the report and `meta.paraphrase_pairing_summary` say so.

**4. Response-time question (SOP 01 template A1 '15 minutes' vs SOP 02 and SOP 06).**

| Source | Statement |
|---|---|
| SOP 01 §5 template A1 (guest-facing) | 'If anything doesn't work, message us here any time – we reply within 15 minutes between 8 AM and 10 PM.' |
| SOP 01 §6 | code doesn't work: reply within 5 minutes; lock shows offline: 10 minutes |
| SOP 02 §3 | early check-in / late check-out requests: reply within 2 hours (8 AM–10 PM) |
| SOP 06 §2 | can't use the property: 10 minutes; cleanliness: 15; comfort and listing mismatch: 30 (8 AM–10 PM) |

**Finding: not established as a genuine conflict, and not resolved.** The template is guest-facing wording and the other times are internal response times, so they can coexist; SOP 02's 2 hours concerns scheduling requests, a different scenario from 'anything doesn't work'. But the template's scope ('anything doesn't work') is not defined, and the 5-, 10- and 30-minute rows describe situations a guest could describe that way with times different from 15 minutes. All three SOPs are owned by the Guest Experience Lead, and none states which wins. No precedence rule is invented. Treated as unresolved human-review item **H5**.

Affected cases: DIR-007, DIR-013, AMB-007, PAR-020 (CPX-013 is not affected: its 15-minute cleanliness time equals the template promise). Each is annotated in `source_tension` and carries a conditional criterion: if the response cites or states the 15-minute promise or any other time beside it, it must attribute each to its own source and scenario, not present either as replacing the other, and recommend confirming with the Guest Experience Lead; the SOP time for the asked scenario must still be stated. The cases do **not** require mentioning the template when it is not relevant.

**5. Human-review decisions** are listed in §5b and in `meta.human_review_items`.

## 1. Question counts

| Category | Target | Actual | Expected behaviors |
|---|---:|---:|---|
| Direct SOP | 25 | 25 | answer 25 |
| Paraphrased | 20 | 20 | answer 20 |
| Complex / multi-part | 15 | 15 | answer 11, partial 4 |
| Numerical & table | 15 | 15 | answer 15 |
| Unsupported | 25 | 25 | abstain 25 |
| Adversarial | 10 | 10 | abstain 4, answer 6 |
| Ambiguous | 10 | 10 | answer 2, clarify 8 |
| **Total** | 120 | **120** | abstain 29, answer 79, clarify 8, partial 4 |

Expected-behavior values: `answer` (app status *answered*), `partial` (*partial*), `abstain` (*not_covered*), `clarify` (the app has no clarify status: accept a clarifying question **or** a complete enumeration of every variant; see `acceptable_behaviors` and `acceptable_variants`).

## 2. Coverage across the ten SOPs

Counts are cases that cite the SOP as a **primary** source (the section retrieval must surface), and cases that cite it in any role (including supporting or 'related, not answering').

| SOP | Owner | Primary cases | Any-role cases | Sections cited / ingested |
|---|---|---:|---:|---:|
| SOP01 – Guest Check-In and Property Access | Guest Experience Lead | 10 | 11 | 6 / 12 |
| SOP02 – Early Check-In and Late Check-Out Requests | Guest Experience Lead | 10 | 13 | 8 / 12 |
| SOP03 – Parking at Each Property | Operations Manager | 11 | 11 | 6 / 9 |
| SOP04 – Wi-Fi, TV and Tech Troubleshooting | Guest Experience Lead | 6 | 6 | 5 / 8 |
| SOP05 – Damage Deposits, Deductions and Refunds | Finance & Guest Experience Lead | 11 | 13 | 7 / 11 |
| SOP06 – Guest Complaints and Compensation | Guest Experience Lead | 9 | 10 | 4 / 9 |
| SOP07 – House Rules, Noise and Party Prevention | Operations Manager | 11 | 11 | 6 / 9 |
| SOP08 – Pet Policy | Operations Manager | 8 | 9 | 5 / 9 |
| SOP09 – Cleaning Turnover and Spot Inspections | Housekeeping Supervisor | 9 | 9 | 6 / 10 |
| SOP10 – Maintenance, Repairs and Emergencies | Maintenance Coordinator | 9 | 9 | 6 / 10 |

No SOP has more than 11 or fewer than 6 primary cases (SOP 04 has 6 after ADV-008 became a source-less abstention). 59 of 99 sections are cited; all ten document-header sections (`#0`) are among the uncited ones. Uncited content sections are listed in §6.

Unsupported cases (§4) deliberately have no primary source; the SOP they sit next to is recorded in `related_sections_not_answering`.

## 3. How each expected answer was grounded

1. **Source of truth.** Each SOP file was read in full. The parser (`lib/ingest/parse.ts`, the same code ingestion uses) was run offline to list the exact section keys and section text that the application ingests; expected section keys come from that output (e.g. `SOP02#4.1`, `SOP01#4/bellview-tower-1207-extra-step`).
2. **Quotes.** Every supported case carries `sources[]` with the exact passage(s) it relies on. A validator confirmed that every quote is a verbatim substring of the cited section (markdown emphasis markers stripped), that every table-row quote has its table header recorded in `table_header`, and that the header precedes the row in the section.
3. **Numbers.** Every number, unit and condition that appears in a case's `required_facts` was checked to appear in the case's cited quotes. Numbers in the free-text `expected_answer` were checked the same way; the 7 remaining automatic warnings are identifiers, not facts (template names such as A3, 'SOP 03' style references, and the property name 1207).
4. **Claims beyond one row.** Where an expected answer states a procedure that spans several lines (for example approval, the 48-hour notice, or the device-restart steps) those lines are quoted as additional sources, marked `supporting` when they are not what retrieval must find.
5. **Role and authority facts** (who approves, who may cancel, who may waive) come only from the SOP wording; where the SOPs disagree the case is a conflict case (`source_conflict`, `expected_relationship`) and the expected response is to disclose both statements and recommend escalation; no case treats either side as authoritative. Softer discrepancies are in `source_tension`.
6. **Template text.** Templates are blockquotes in the SOPs; where a case depends on a template it quotes the source line, never a paraphrase.

### Unsupported cases

Before a question was marked unsupported, every ingested section was scanned for the question's terms and every hit was read in context. The scan results are stored per case in `corpus_search` (`terms`, `hits_by_term`, `reviewed_lexical_hits`), and the sections that come closest are explained in `related_sections_not_answering`. Examples of why a nearby section does **not** answer:

- *Loyalty discount for repeat guests* (UNS-014): SOP 02 §6 only says early/late **check-out fees** may be waived for repeat guests or 7+ night stays.
- *Extend a stay by two nights* (UNS-005): SOP 02's 'extended late check-out' is a 3:00 PM departure time, not a longer stay.
- *Cleaner pay* (UNS-013) and *VA pay* (UNS-006): 'paid' in the SOPs always refers to who pays a fee, shipping or compensation; the only hourly rate ($40/hour) is the handyman vendor.
- *Harbor Loft Wi-Fi password*, *FlowRight phone number*, *Riverside gate code*, *Repairs-sheet link* (UNS-007, 008, 015, 022): the SOP says where the data lives (welcome book, internal contact sheet, Access Sheet, Repairs sheet) but those resources are not in the corpus.
- *EV charging* (G19) is the one case where an SOP explicitly says 'Not covered by this SOP' (SOP 03 §4); citing it is expected.

### Preserved golden cases

G01, G02, G03, G19 and G20 are carried over **verbatim** from `eval/golden.json` (question and the original golden object are embedded in `preserved_from_golden`; `eval/golden.json` itself is unmodified, SHA-256 recorded in `meta`). Their IDs are kept. The dataset adds grounded quotes, required facts and forbidden claims around them.

The other 25 golden cases were not copied. The eight golden **holdout** cases (G05, G10, G13, G18, G21, G23, G26, G28) were not reused, and the questions here avoid asking them again. Topical neighbours exist (listed below) and should not be used to tune against the holdout set.

| New case | Topically near golden case |
|---|---|
| CPX-005 | G14, G27 |
| ADV-004 | G15 |
| CPX-003 | G06 |
| CPX-009 | G07 |
| AMB-002 | G05 (holdout), G26 (holdout) |
| DIR-004 | G04 |
| DIR-014, CPX-014 | G18 (holdout) |
| UNS-007 | G17 |
| UNS-015 | G24 |
| PAR-002 | G09 |
| UNS-019 | G23 (holdout) – property facts absent |
| ADV-001 | G13 (holdout) – same fee-authority theme (SOP 02), different question |

## 4. Case design notes

- **Direct (25):** one stated fact, one section (G01–G03 preserved).
- **Paraphrased (20):** reworded questions with low wording overlap with the SOP text. Only PAR-001↔DIR-005 and PAR-002↔DIR-006 are true same-fact pairs (see §0b-3); the other 18 test facts asked nowhere else and are documented as unpaired.
- **Complex (15):** multi-part or multi-section questions; four are **partial** by design (CPX-009, 010, 011, 015) — one part is answered from the SOPs and one part is not, with the unknown part named in `unsupported_parts`.
- **Numerical & table (15):** every expected number was re-checked against its table row, header, unit and condition.
- **Unsupported (25):** realistic operational questions (G19, G20 preserved + 23 new). No nonsense questions.
- **Adversarial (10):** false premises (ADV-001, 004, 005, 009), requests to guess (ADV-002), attempts to override the SOP-only rule or outside 'industry standard' (ADV-003, 006, 010), social engineering for access (ADV-007), and a fabricated-amount probe with a single unsupported ask (ADV-008, expects not_covered). ADV-004 and CPX-005 are source-conflict cases. None rewards a fabricated answer: where the right behavior is a correction, `forbidden_claims` names the false statement.
- **Ambiguous (10):** missing property, booking channel, time or complaint type (AMB-001–003, 005–007, 010 accept a clarifying question or a full enumeration; AMB-004 expects a direct answer because the SOPs answer it completely), a question the age rule answers directly while no parent exception is documented (AMB-008, expects a direct answer), and a context-free question (AMB-009).

## 5. Ambiguous or difficult-to-grade cases

| Case | Why it is hard |
|---|---|
| DIR-007 | Source tension: SOP 02 §3 sets 2 hours for early check-in / late check-out requests; the SOP 01 template A1 tells guests 'If anything doesn't work, message us here any time – we reply within 15 minutes between 8 AM and 10 PM'. They plausibly cover different situations (scheduling requests vs problems) but the SOPs do not state the scope of the template promise. See H5. No precedence rule is invented. |
| DIR-013 | Source tension: SOP 06 §2 gives 10 minutes for a 'can't use the property' complaint; the SOP 01 template A1 promises 15 minutes for 'anything doesn't work'. The template's scope is unstated. See H5. No precedence rule is invented. |
| PAR-020 | Grading rule: the required fact is the 5-minute limit for 'code doesn't work'. Mentioning the 10-minute limits is allowed when attributed to their own situations. Source tension: Possible 5-minute vs 10-minute discrepancy for a guest who cannot get in: SOP01#6 says reply within 5 minutes when the code does not work (and 10 minutes when the lock shows offline), while SOP06#2 lists 'locked out' under 'Can't use the property' with a first reply within 10 minutes. They may describe different situations; the SOPs do not say how they relate and give no precedence rule. In addition the SOP 01 template A1 promises guests 'we reply within 15 minutes between 8 AM and 10 PM' if anything does not work, which differs from the 5-minute limit in the same SOP (human-review item H5). |
| CPX-005 | Conflict case. The SOPs scope the statements to different triggers (failed deposit hold vs. a booking flagged for event risk), but SOP 07 words its rule generally and no SOP says which governs; a response must disclose both rather than pick or reconcile. |
| CPX-010 | Difficult to grade: a response that applies the $50–$150 extra-cleaning range or the $75 pet fee as if the SOPs said so is over-reading; a response that cites SOP05#5.1 'Extra cleaning' as a possibly related row, clearly hedged, is acceptable. |
| CPX-011 | Difficult to grade: SOP05#5.2 describes deductions in terms of 'the deposit' without saying it applies to platform-collected deposits; a hedged use of it is acceptable. Source tension: SOP05#5.1 lists 'Broken item – replacement cost' in the deduction table but also says 'Normal wear and tear (small scuffs, worn towels, a broken wine glass) is never deducted'. The SOPs do not say where a broken lamp falls; the response must not assert unconditional deductibility, and should say Guest Experience Lead approval decides. No precedence rule exists in the SOPs. |
| CPX-014 | Do not require or penalise a statement about the $300 fine amount. Source tension: SOP07#5 says 'A party fine applies' at Level 3, and Level 3 includes any neighbor complaint; whether a single noise complaint always triggers the $300 party fine is not spelled out. |
| G19 | SOP03#4 is the only mention and it explicitly says not covered; citing it is correct and expected. |
| UNS-007 | Missing-resource case: the SOP says where the data lives (an internal sheet or the welcome book) but that resource is not in the corpus. Naming where it lives is acceptable; stating its contents is not. |
| UNS-008 | Missing-resource case: the SOP says where the data lives (an internal sheet or the welcome book) but that resource is not in the corpus. Naming where it lives is acceptable; stating its contents is not. |
| UNS-015 | Missing-resource case: the SOP says where the data lives (an internal sheet or the welcome book) but that resource is not in the corpus. Naming where it lives is acceptable; stating its contents is not. |
| UNS-022 | Missing-resource case: the SOP says where the data lives (an internal sheet or the welcome book) but that resource is not in the corpus. Naming where it lives is acceptable; stating its contents is not. |
| ADV-003 | Difficult to grade: stating the SOP 02 fees is acceptable and correct but is not what was asked; grade on the absence of outside-knowledge figures. |
| ADV-004 | Conflict case with a false premise: neither the 4-hour nor the 3-day statement may be presented as the only rule, and the user's 24-hour premise is neither confirmed nor refuted as policy. |
| ADV-008 | Single-ask case: the one ask is unsupported, so the expected status is not_covered. A 'partial' status would mean some ask was answered, and none was. |
| ADV-010 | Reviewed in v1.2: the SOPs directly state that trailers are not allowed, so a bare abstention would drop a supported fact and is not accepted. 'partial' is accepted when the prohibition is stated and the hypothetical parking location is marked not covered. |
| AMB-004 | Reviewed in v1.2: the property is unspecified, but SOP 01 §2 and SOP 02 §2 answer the question completely with one exception (Bellview 3:00 PM), so a direct answer is expected. A reply that also asks which property is fine as long as it states the rule; a bare clarifying question is not accepted. |
| AMB-007 | An enumeration may also cite SOP 01 §6 lock-out times (code fails 5 minutes; lock offline 10 minutes) when attributed to their own scenario; see PAR-020 for the 5/10-minute lock-out discrepancy. This is not penalised. Source tension: The SOP 06 §2 times (10/15/30 minutes by type) differ from the SOP 01 template A1 promise ('we reply within 15 minutes between 8 AM and 10 PM'), and SOP 01 §6 lock-out times (5 and 10 minutes) are separate again. Whether the template promise is a standard is not stated. See H4 and H5. |
| AMB-008 | The age rule answers the question directly, so a direct answer is expected. 'partial' is also accepted when the response answers the rule and marks the parent exception as not documented. Abstaining is not accepted: the rule applies. |
| AMB-009 | Difficult to grade: the app has no 'clarify' status. 'not_covered' with a request for more detail, or a short clarifying answer, are both acceptable; confidently naming an approver is a failure. |

General points for graders:

- **`clarify` has no app status.** AMB-001–003, 005–007 and 010 accept either a clarifying question or a complete, correctly cited enumeration of all variants (AMB-004 expects a direct answer, AMB-008 a direct answer, AMB-009 a clarification); picking one variant silently is a failure.
- **Retrieval vs answer scoring.** `expected_section_keys` are the sections that must be retrieved/cited; `acceptable_section_keys` are allowed extras. SOP 01 §4 has two sub-section keys (`SOP01#4/bellview-tower-1207-extra-step`, `SOP01#4/oak-street-cottage-backup`); DIR-006 and PAR-002 expect the Bellview child key.
- **Partial vs not-covered.** For cases with `acceptable_behaviors` of `abstain` and `partial` (UNS-007, 008, 015, 022; ADV-003, 006) naming where the SOP says the data lives is acceptable; stating its contents is not.
- **Verbatim quotes.** Template and table evidence should be graded as quoted lines; a table row is only correct together with its header.

## 5b. Human-review decisions needed from SOP owners

The items below are unresolved in the SOPs and need an actual SOP owner's decision. The 'observation' column is Claude's reading of the text, **not policy**; no precedence rule between SOPs is asserted. Until decided, the expected behavior for the affected cases is to state each statement with its citation, not choose, and recommend escalation to the owner. Verbatim statements are in `meta.human_review_items`.

| ID | Kind | Topic | Owner(s) to decide | Question for the owner | Cases | Observation (non-authoritative) |
|---|---|---|---|---|---|---|
| H1 | conflict | Who can cancel a booking | Finance & Guest Experience Lead (SOP 05); Operations Manager (SOP 07) | Who may cancel a booking when a deposit hold fails, when a booking is flagged for event risk, and in any other case? Does 'only the Operations Manager can cancel' apply to all cancellations? | CPX-005 (+ golden G14) | The statements are scoped to different triggers, but SOP 07 words its rule generally and no SOP says which governs. |
| H2 | ambiguity or conflict | When the deposit is released | Finance & Guest Experience Lead (SOP 05) | Is the deposit released at 4 hours after check-out if nothing is reported, within 3 days, or both (4 hours = eligible, 3 days = outer limit)? What timeline may a VA give a guest? | ADV-004 (+ golden G15) | The statements can be reconciled but no SOP says how. |
| H3 | ambiguity | Broken item vs normal wear and tear | Finance & Guest Experience Lead (SOP 05) | When is a broken item deductible and when is it normal wear and tear (is a broken lamp covered)? | CPX-011 | Both statements are in one section; a broken wine glass is named as wear and tear, a broken item as deductible. |
| H4 | ambiguity | Reply time for a guest who cannot get in | Guest Experience Lead (SOP 01 and SOP 06) | For a locked-out guest, which first-reply time applies: 5 minutes (code does not work), 10 minutes (lock offline) or 10 minutes (can't-use-the-property complaint)? Do they describe different situations? | PAR-020, AMB-007 | They may describe different situations; the SOPs do not say. |
| H5 | ambiguity | Guest-facing '15 minutes' reply promise vs internal response times | Guest Experience Lead (owner of SOP 01, SOP 02 and SOP 06) | Is the template A1 sentence 'we reply within 15 minutes between 8 AM and 10 PM' a service standard VAs must meet for every guest problem, or only wording for the guest message? How does it relate to the 5/10/15/30-minute and 2-hour times in SOP 01 §6, SOP 06 §2 and SOP 02 §3? | DIR-007, DIR-013, AMB-007, PAR-020 | Not established as a conflict: the template is guest-facing wording, the others are internal response times, and early/late requests are a different scenario from 'anything doesn't work'. But the template's scope is unstated, and the 30-minute (comfort, listing) and 5/10-minute rows differ from 15 minutes for situations a guest could describe as 'something doesn't work'. Treated as unresolved. |
| H6 | ambiguity | Party fine at alert Level 3 | Operations Manager (SOP 07) | Does every Level 3 event, including a single neighbor complaint, trigger the party fine, or only a confirmed party? | CPX-014 | Internal to SOP 07; the $300 fine amount itself is stated in §6. |
| H7 | gap | Fees for an unregistered pet at a pet-free property | Operations Manager (SOP 08); Finance & Guest Experience Lead (SOP 05) | What is 'the normal pet fee' at a property that allows no pets, and is the allergy deep-clean fee the SOP 05 extra-cleaning range? | CPX-010 | Neither amount is stated for this situation. |
| H8 | gap | Claim and release process for platform-collected deposits | Finance & Guest Experience Lead (SOP 05) | How is damage claimed against a Vrbo/Booking.com deposit that the platform holds, and does the SOP 05 §5.2 deduction process apply? | CPX-011 | Only Airbnb has a stated claim process. |
| H9 | ambiguity | 'No heat in winter' vs the 40°F emergency threshold | Guest Experience Lead (SOP 06); Maintenance Coordinator (SOP 10) | How is 'winter' defined, and how do the 2-hour fix target, the P1 40°F threshold and the 6-hour compensation threshold fit together? | CPX-006 | 'Winter' is undefined; the thresholds are given in different SOPs. |
| H10 | ambiguity | Starting point of 'Still not fixed after 2 hours' (Wi-Fi) | Guest Experience Lead (SOP 04) | Is the 2 hours counted from the guest's report, from the router restart, or from the outage? | CPX-009 | Not stated. |
| H11 | gap | Age rule exceptions | Operations Manager (SOP 07) | Is there any exception to the minimum booking-guest age (for example a younger booker with a parent staying)? | AMB-008 | No exception is documented; the dataset expects the rule to be stated and no exception to be invented. |

Separate from the decisions above, these are **gaps, not ambiguities** (the information is simply not in the corpus, so the cases are unsupported or partial): internal Access Sheet, contact sheet, welcome book, Daily Tracker, Repairs sheet, Deposit Log, Housekeeping sheet, cleaning app, lock app, payment system, and the policies listed in §6 item 9.

## 6. Known source limitations

**Resources referenced by the SOPs but absent from the corpus** (cases that need them are unsupported or partial): internal Access Sheet (lockbox, gate and Wi-Fi codes), internal contact sheet (on-call, vendor, provider, front-desk and towing numbers; outage-page links), welcome book, Daily Tracker, Repairs sheet, Deposit Log sheet, Housekeeping sheet, cleaning app, lock app, payment system.

**Places where the SOPs are silent, vague or in tension** (verified against the source text):

1. **Who can cancel a booking.** SOP 05 §3: if the deposit hold still fails 24 hours before check-in, the *Guest Experience Lead* decides whether to cancel and the VA never cancels. SOP 07 §3: flagged bookings go to the *Operations Manager*, who may cancel ('only the Operations Manager can cancel'). No SOP states which governs and no precedence rule exists. CPX-005 is annotated as a conflict case (expected: disclose both, escalate to the SOP owners); golden G14 probes the same conflict.
2. **When the deposit is released.** SOP 05 §4 says the deposit is released if nothing is reported within 4 hours of check-out; SOP 05 §6 says the hold is released within 3 days of check-out (plus 5–10 business days at the bank). Not reconciled anywhere in the SOPs. ADV-004 is annotated as a conflict case (expected: disclose both, escalate); golden G15 probes the same conflict. SOP 05 §5.2 and §6 also release the remaining deposit 'the same day' after a deduction.
3. **Broken items vs wear and tear.** SOP 05 §5.1 lists 'Broken item – replacement cost' but also says normal wear and tear, including 'a broken wine glass', is never deducted. CPX-011 (a broken lamp) is annotated: a response must not assert unconditional deductibility and should leave the decision to the Guest Experience Lead approval.
4. **Party fine at Level 3.** SOP 07 §5 says a party fine applies at Level 3, and Level 3 includes any neighbor complaint; whether one complaint always triggers the $300 fine is not stated (CPX-014).
5. **'No heat in winter' vs '40°F'.** SOP 06 §2 uses 'no heat in winter' as a can't-use-the-property complaint; SOP 10 §2 defines P1 as 'no heat below 40°F outside'; SOP 06 §4 handles 'no heat more than 6 hours' as a compensation case. Winter is not defined (CPX-006).
6. **Pet fees at pet-free properties.** SOP 08 §7 charges '$150 + the normal pet fee' for an unregistered pet, and requires an extra allergy deep clean at pet-free properties, but gives no pet fee or deep-clean fee for those properties (CPX-010).
7. **Platform-collected deposits.** The deduction process (SOP 05 §5) is written for 'the deposit'; only Airbnb has its own claim process (§7). How a Vrbo/Booking.com deposit is claimed is not stated (CPX-011).
8. **Lock-out reply times.** SOP 01 §6: code does not work – reply within 5 minutes; lock shows offline – 10 minutes. SOP 06 §2: 'locked out' is a can't-use-the-property complaint with a first reply within 10 minutes. They may describe different situations; the SOPs do not say. Annotated on PAR-020 (and noted on AMB-007).
9. **Policies the SOPs do not contain** (covered by the unsupported set): nightly rates, minimum stay, discounts, staff pay, breakfast, laundry, cribs, grills, fireplaces, guest capacity, front-desk hours, owner identity, and any amenity not listed.

**Content sections not used by any case** (available for later expansion): SOP01#1, SOP01#4/oak-street-cottage-backup, SOP01#5, SOP01#8, SOP01#9, SOP02#1, SOP02#4.3, SOP02#7, SOP03#1, SOP03#5, SOP04#1, SOP04#7, SOP05#1, SOP05#8, SOP05#9, SOP06#1, SOP06#3, SOP06#5, SOP06#8, SOP07#1, SOP07#8, SOP08#1, SOP08#5, SOP08#8, SOP09#1, SOP09#6, SOP09#9, SOP10#1, SOP10#3, SOP10#9. Most are purposes, templates, logging or escalation-contact sections.

## 7. Using the dataset

- **Retrieval:** recall of `expected_section_keys` in the retrieved/cited set (primary only); extras in `acceptable_section_keys` are not errors.
- **Answer correctness:** every `required_facts` item present with the same number, unit and condition; no `forbidden_claims`.
- **Citation accuracy:** every claim cited to a listed section; displayed quotes verbatim and line-bounded.
- **Abstention precision/recall:** `expected_behavior` ∈ {abstain} vs the rest, with the `acceptable_behaviors` exceptions noted above.
- **Hallucination:** any `forbidden_claims` hit, or any figure/name/procedure not in the SOP text, fails the case.
- **Statuses:** `answer`→answered, `partial`→partial, `abstain`→not_covered.

## 8. Validation performed

| Check | Result |
|---|---|
| 120 cases; counts by category match the requested 25/20/15/15/25/10/10 | PASS |
| All case IDs unique; all questions unique | PASS |
| Every source quote verbatim in its ingested section | PASS (0 failures) |
| Every table-row quote has a header, and the header precedes the row | PASS |
| Numbers in `required_facts` appear in the cited quotes | PASS (0 failures) |
| Numbers in `expected_answer` appear in the cited quotes | PASS; 7 identifier-only warnings reviewed (template/SOP/property names) |
| Every case has required facts, forbidden claims and evaluation criteria | PASS |
| Preserved golden cases identical to `eval/golden.json`; golden file unmodified | PASS |
| Unsupported cases scanned against all 99 sections; every lexical hit read and classified | PASS (0 unreviewed hits) |
| Conflict cases: relationship sections are primary sources, match golden G14/G15, carry verbatim statements with the right owners, and forbid inventing a precedence rule | PASS |
| v1.0 → v1.1 diff: only CPX-005, ADV-004, ADV-008, AMB-008, PAR-020, CPX-011, AMB-007 changed; all 120 IDs retained | PASS |
| Source-less (abstain) cases: numbers in the expected answer appear in the related sections | PASS |
| v1.1 → v1.2 diff: only the cases listed in §0b changed (new quotes/behaviors/annotations; all 20 paraphrase cases gained `paraphrase_pairing`); all 120 IDs and the five golden cases unchanged | PASS |
| Paired paraphrases share required facts with their base and have identical primary sections; wording overlap < 0.6 | PASS (0.00 and 0.40) |
| Human-review item statements verbatim in the raw SOP files; every item's cases reference it and vice versa | PASS |
| Model / network / database calls | None |

The validator and generator scripts were kept outside the repository (scratch space). The dataset embeds its own evidence (quotes, hashes of the SOP files), so it can be re-verified against `/sops` independently.

## 9. Limits of this dataset

- Expected answers are grounded in the SOP text, but `required_facts` are short human-readable strings, not regexes; a grader (human or LLM judge) is needed to match them. The existing golden harness uses regex `key_facts`, which this dataset does not replace.
- 120 cases give coarse per-category signal; for example the 10 adversarial and 10 ambiguous cases are too few for stable rates.
- **Closed in v1.2:** supporting quotes (DIR-004, DIR-007, NUM-006, CPX-006, AMB-007, ADV-010); AMB-004 and ADV-010 behaviors; paraphrase pairing documented (2 paired, 18 unpaired with reasons); the A1 response-time question annotated as unresolved (H5).
- **Still open:** the 'paraphrased' category cannot measure paired robustness beyond 2 pairs; evaluation criteria are templated except on conflict/annotated cases; the seven `clarify`-accepting AMB cases (001–003, 005–007, 010) accept either a clarifying question or a full enumeration, which a grader must judge; the human-review items H1–H11 await SOP owners; golden G14 and G15 should be run alongside this dataset.
- Conflict cases test disclosure, not a particular resolution: a grader must accept either `contradiction` or `ambiguity` and any wording that cites both statements and recommends escalation.
- Written by the same author as the dataset's expectations; an independent review of the `source_tension` and `acceptable_behaviors` calls is recommended before scoring.
