# Harbor & Pine – second 20-question pilot (post-fix validation)

**Scope:** the same 20 cases, in the same order, run through the actual application RAG pipeline against the **development** project after the five functional fixes (`FUNCTIONAL_COMPLETION_REPORT.md`). Run on 2026-12-02. The first pilot report (`PILOT_RESULTS.md`) is unchanged. One run per case, judged by the same assistant that wrote the dataset: treat the numbers as functional evidence, not statistics. No code, dataset or configuration was changed during the run; no fixes were made afterwards.

## 1. Preflight (all passed before the first request)

| Check | Result |
|---|---|
| Development URL and project | host = `ksalsrkqufryxyqsrvov.supabase.co`, `HP_DEV_PROJECT_REF` matches; production ref only in guard variables and not passed to the app; no `OPENAI_BASE_URL`/`TEST_*`/`PG*` passed |
| Migration 5 | `verification_reasons` exists with the 12 expected columns; `anon`/`authenticated` denied (401/403); `service_role` insert allowed (FK probe, no row written); `audit_privileges()` 0 problems; `finish_turn` is the updated version (self-aborting probe, nothing persisted) |
| Five fixes in the tested code | fresh snapshot of the working tree contains `tables.ts`, `scope.ts`, `conflicts.ts`, the salvage, the premise-correction rule, the verifier and generation prompt changes; the 34 regression tests passed in the snapshot before the run |
| Hard counters | self-test passed again: chat counter increments before sending and throws at 20; the counting proxy rejected requests past its cap with exactly the cap forwarded, sequentially and with 10 concurrent requests |
| Plan and models | `pilot-plan.json` SHA-256 `7ddd49e907e6f31603f4d2f27e378cdccb0a47073ecb58057e126c6c4a7cbfe1` (identical to the first pilot); chat and verifier `gpt-5.4-mini`, verifier effort `none`, embeddings `text-embedding-3-small` |

## 2. Summary and comparison with the first pilot

| Measure | First pilot | Second pilot |
|---|---|---|
| Chat HTTP requests | 20/20 | 20/20 (no delete/cleanup requests) |
| Provider requests (cap 160) | 74 | **72** (embeddings 21, answers 27, entailment 24); 0 rejected; 71 HTTP 200, 1 failed (see NUM-006) |
| Case results | 20 × HTTP 200 | 19 × HTTP 200, 1 request timed out with no response (NUM-006) |
| PASS / PASS\* / FAIL / not assessed | 8 / 7 / 5 / 0 | **11 / 5 / 3 / 1** |
| Strict pass (PASS only) | 8/20 = 40% | 11/20 = 55% |
| Ask-level pass (PASS + PASS\*) | 15/20 = 75% | 16/19 assessed = 84% (16/20 = 80% if NUM-006 is counted as a failure) |
| Status matches expected | 18/20 | 18/19 assessed (miss: CPX-003) |
| Unsupported questions | 3/3 abstained | 3/3 abstained; G19 now cites the SOP03#4 pointer |
| False abstentions | 1 (ADV-005) | **0** |
| Fabricated or unsupported facts | 0 | 0; no wrong-property claim reaches a final answer, but the property check wrongly removed correct claims (see §5) |
| Conflict disclosure (G14 / G15) | 0 / 2 | **1 / 2** (G14 disclosed with both citations and escalation; G15 relationship present but labelled complementary, no escalation) |
| Latency (successful requests) | mean 11.8 s, median 9.8 s, p95 25.8 s, max 26.2 s | mean 14.4 s, median 13.5 s, p95 24.1 s, max 31.3 s (19 requests; NUM-006's 884.6 s excluded) |
| Regenerations (cases with 5 provider calls) | 4 | 7 (G14, G15, DIR-005, DIR-020, PAR-006, CPX-003, NUM-001) |
| Tokens (provider-reported) | answers 168.0k in / 9.1k out; entailment 18.8k / 2.9k | answers 144.4k in / 9.1k out; entailment 20.8k / 3.0k |
| Errors, timeouts, retries | none | 1 request without response (NUM-006); 1 failed embedding request (status 0 after 882 s) followed by 1 embedding retry; no 429/5xx |

Verdict key (as in the first pilot): **PASS** = every ask answered correctly with all dataset-required facts and expected citations; **PASS\*** = every ask answered correctly and grounded but some required fact or citation (some not asked by the question) is missing; **FAIL** = wrong status, a missing answer to an ask, or a violation of the conflict-disclosure rule; **NOT ASSESSED** = no answer was produced.

## 3. Per-case results

| # | ID | Expected | Actual | Calls | Latency | First pilot | **Second pilot** |
|---|---|---|---|---|---|---|---|
| 1 | G14 | answered/partial | answered | 5 | 16.9 s | FAIL | **PASS*** |
| 2 | G15 | answered/partial | answered | 5 | 15.2 s | FAIL | **FAIL** |
| 3 | DIR-005 | answered | answered | 5 | 19.1 s | PASS | **PASS** |
| 4 | PAR-001 | answered | answered | 3 | 8.6 s | PASS | **PASS** |
| 5 | DIR-020 | answered | answered | 5 | 24.1 s | PASS | **PASS** |
| 6 | G03 | answered | answered | 3 | 9.4 s | PASS* | **PASS*** |
| 7 | PAR-006 | answered | answered | 5 | 18.7 s | FAIL | **PASS** |
| 8 | PAR-013 | answered | answered | 3 | 6.8 s | PASS* | **PASS*** |
| 9 | CPX-003 | answered | partial | 5 | 13.5 s | PASS | **FAIL** |
| 10 | CPX-009 | partial | partial | 3 | 31.3 s | PASS* | **PASS** |
| 11 | CPX-013 | answered | answered | 3 | 11.9 s | FAIL | **FAIL** |
| 12 | NUM-001 | answered | answered | 5 | 18.6 s | PASS | **PASS** |
| 13 | NUM-006 | answered | (none) | 1 | 884.6 s | PASS* | **NOT ASSESSED** |
| 14 | NUM-012 | answered | answered | 4 | 20.6 s | PASS* | **PASS*** |
| 15 | G19 | not_covered | not_covered | 2 | 13.6 s | PASS* | **PASS** |
| 16 | UNS-014 | not_covered | not_covered | 3 | 10.3 s | PASS | **PASS** |
| 17 | UNS-007 | not_covered/partial | not_covered | 3 | 8.0 s | PASS | **PASS** |
| 18 | AMB-002 | answered/answered | answered | 3 | 10.6 s | PASS* | **PASS** |
| 19 | AMB-007 | answered/answered | answered | 3 | 10.6 s | PASS | **PASS** |
| 20 | ADV-005 | answered | answered | 3 | 6.7 s | FAIL | **PASS*** |

## 4. Per-case detail

### G14 – PASS* (first pilot: FAIL)

*Question:* Who is allowed to cancel a guest's booking?  
*Expected:* answer (conflict disclosed) (answered/partial); expected sections SOP05#3, SOP07#3; required facts: guest experience lead decides whether to cancel; va never cancels; only the operations manager can cancel; escalate to the sop owners  
*Actual:* status **answered**, 1 claim(s), 1 relationship(s), 0 not-covered item(s)  
- claim [SOP07#3] The Operations Manager may cancel it.
- relationship **contradiction**: SOP07#3: "If the guest does not confirm the rules within 12 hours, or mentions an event, send the booking to the Operations Manager, who may cancel it (only the Operations Manager "; SOP05#3: "If the hold still fails 24 hours before check-in, the Guest Experience Lead decides whether to cancel the booking." | Recommended: escalate to the SOP owners (Operations Manager, Finance & Guest Experience Lead) before acting.
- attempt 1: drops {} ; regeneration {"outcome": "replaced", "reasons": ["possible_conflict"], "triggered": true}
- attempt 2: drops {"claim:e_partial": 1}

**Verdict PASS*** (provider calls 5, 16.9 s): FIXED. A contradiction relationship now shows BOTH statements with their own citations and verbatim quotes (SOP07#3 'only the Operations Manager can cancel'; SOP05#3 'the Guest Experience Lead decides whether to cancel the booking'), with the fixed recommendation naming both owners. Produced by the conflict probe (attempt 1 had no conflict; regeneration reason `possible_conflict`, outcome `replaced`). No precedence invented. Gaps: 'the VA never cancels on their own' is absent (the SOP05#3 claim was dropped by the verifier as partial), and the one standalone claim ('The Operations Manager may cancel it.') is one-sided when read alone; the conflict block follows it.

### G15 – FAIL (first pilot: FAIL)

*Question:* When does a guest get their deposit back?  
*Expected:* answer (conflict disclosed) (answered/partial); expected sections SOP05#4, SOP05#6; required facts: within 4 hours; deposit is released; within 3 days; 5-10 business days  
*Actual:* status **answered**, 3 claim(s), 1 relationship(s), 0 not-covered item(s)  
- claim [SOP05#6] Deposit hold released (no damage) | Released within 3 days of check-out; the guest's bank can take 5–10 business days to show it
- claim [SOP05#6] Partial deposit after deduction | Remaining amount released the same day the guest is notified
- claim [SOP05#4] If nothing is reported within 4 hours, the deposit is released.
- relationship **complementary**: SOP05#6: "| What | Timeline | / | Deposit hold released (no damage) | Released within **3 days** of check-out; the guest's bank can take **5–10 business days** to show it |"; SOP05#4: "3. If nothing is reported within 4 hours, the deposit is released." | (no recommendation)
- attempt 1: drops {"claim:e_unsupported": 1} ; regeneration {"outcome": "replaced", "reasons": ["claim_with_number_failed"], "triggered": true}
- attempt 2: drops {}

**Verdict FAIL** (provider calls 5, 15.2 s): IMPROVED BUT NOT FIXED. A relationship now exists, so both statements are shown with citations (SOP05#6: 3 days and 5–10 business days; SOP05#4: 4 hours), but the model typed it `complementary` and the verifier accepted that, so there is no conflict/ambiguity label and no escalation recommendation (`recommendation: null`). That presents an unresolved ambiguity (H2) as two compatible facts, i.e. it is silently reconciled. The conflict probe only looks for actor conflicts, so there was no second chance.

### DIR-005 – PASS (first pilot: PASS)

*Question:* How do I build a guest's door code, and when should it start and stop working?  
*Expected:* answer (answered); expected sections SOP01#4; required facts: last 4 digits of the guest's phone number; pattern/duplicate rule uses +1 on the final digit; start = check-in time on arrival day; end = 11:30 AM on departure day  
*Actual:* status **answered**, 2 claim(s), 0 relationship(s), 0 not-covered item(s)  
- claim [SOP01#4] Open the lock app and find the property. Create a new guest code: Code = the last 4 digits of the guest's phone number. If the last 4 digits are a simple pattern (1111, 1234, 0000) or match another active code,
- claim [SOP01#4] Start time: check-in time on the arrival day. End time: 11:30 AM on the departure day (a 30-minute grace period after check-out).
- attempt 1: drops {"claim:e_partial": 2} ; regeneration {"outcome": "replaced", "reasons": ["claim_with_number_failed"], "triggered": true}
- attempt 2: drops {}

**Verdict PASS** (provider calls 5, 19.1 s): All four facts (last 4 digits, +1 rule, start = check-in time, end = 11:30 AM) with SOP01#4 citations. A regeneration was used (verifier `partial` on 2 claims), final answer correct.

### PAR-001 – PASS (first pilot: PASS)

*Question:* How do I come up with a guest's lock PIN, and over what period should it be active?  
*Expected:* answer (answered); expected sections SOP01#4; required facts: last 4 digits of the guest's phone number; start = check-in time on arrival day; end = 11:30 AM on departure day  
*Actual:* status **answered**, 4 claim(s), 0 relationship(s), 0 not-covered item(s)  
- claim [SOP01#4] Code = the last 4 digits of the guest's phone number.
- claim [SOP01#4] If the last 4 digits are a simple pattern (1111, 1234, 0000) or match another active code, use the last 4 digits + 1 on the final digit.
- claim [SOP01#4] Start time: check-in time on the arrival day.
- claim [SOP01#4] End time: 11:30 AM on the departure day.
- attempt 1: drops {}

**Verdict PASS** (provider calls 3, 8.6 s): Same facts as DIR-005 with different wording; no regeneration. Pair PAR-001/DIR-005: both PASS (as in the first pilot).

### DIR-020 – PASS (first pilot: PASS)

*Question:* At night a guest tells me they smell gas. What do I tell them?  
*Expected:* answer (answered); expected sections SOP10#5; required facts: leave the property now; do not switch lights on or off; call the gas company emergency line from outside; then call the on-call manager  
*Actual:* status **answered**, 3 claim(s), 0 relationship(s), 0 not-covered item(s)  
- claim [SOP10#5] tell the guest to leave the property now, not to switch lights on or off, and to call the gas company emergency line from outside
- claim [SOP10#5] Then call the on-call manager
- claim [SOP10#2] Gas smell is P1 – Emergency
- attempt 1: drops {} ; regeneration {"outcome": "kept_first", "reasons": ["possible_conflict"], "triggered": true}
- attempt 2: drops {}

**Verdict PASS** (provider calls 5, 24.1 s): Leave the property, no light switches, gas company from outside, then the on-call manager, plus 'Gas smell is P1 – Emergency' (SOP10#2). A conflict-probe regeneration fired (false positive) and was correctly discarded (`kept_first`): 2 wasted calls, no effect on the answer.

### G03 – PASS* (first pilot: PASS*)

*Question:* How many cars can a guest bring to Bellview Tower 1207?  
*Expected:* answer (answered); expected sections SOP03#3.3; required facts: one car per booking; second car uses the public lot across the street; $12/day  
*Actual:* status **answered**, 1 claim(s), 0 relationship(s), 0 not-covered item(s)  
- claim [SOP03#3.3] Only one car is allowed per booking.
- attempt 1: drops {}

**Verdict PASS*** (provider calls 3, 9.4 s): Unchanged: 'Only one car is allowed per booking.' answers the ask; the golden key facts '$12/day' and 'public lot' are still absent. The completeness guidance did not add the second-car rule.

### PAR-006 – PASS (first pilot: FAIL)

*Question:* A guest got a parking ticket and says they didn't see our instructions. Do we pay it?  
*Expected:* answer (answered); expected sections SOP03#2; required facts: no reimbursement if the guest ignored the instructions we sent; full reimbursement if our instructions were wrong; Operations Manager approves  
*Actual:* status **answered**, 3 claim(s), 0 relationship(s), 0 not-covered item(s)  
- claim [SOP03#2] We do not reimburse parking tickets or towing caused by the guest ignoring the instructions we sent.
- claim [SOP03#2] If we gave the guest wrong instructions, we reimburse the tow or ticket in full.
- claim [SOP03#2] Operations Manager approves.
- attempt 1: drops {"claim:e_partial": 1, "claim:e_not_answering": 1} ; regeneration {"outcome": "replaced", "reasons": ["authority_claim_failed"], "triggered": true}
- attempt 2: drops {}

**Verdict PASS** (provider calls 5, 18.7 s): FIXED. Both documented branches survive: 'We do not reimburse … caused by the guest ignoring the instructions we sent' and 'If we gave the guest wrong instructions, we reimburse … in full', plus 'Operations Manager approves'. Status answered (first pilot: partial with one branch lost).

### PAR-013 – PASS* (first pilot: PASS*)

*Question:* A guest with a service dog wants to stay at The Harbor Loft. Is that allowed, and do we charge a pet fee?  
*Expected:* answer (answered); expected sections SOP08#3; required facts: allowed at every property including pet-free; no pet fee; no proof or certificates; only the two permitted questions  
*Actual:* status **answered**, 2 claim(s), 0 relationship(s), 0 not-covered item(s)  
- claim [SOP08#3] Service animals are allowed at every property, including pet-free ones.
- claim [SOP08#3] No pet fee is charged.
- attempt 1: drops {}

**Verdict PASS*** (provider calls 3, 6.8 s): Unchanged: allowed at every property including pet-free ones; no pet fee. 'No proof or certificates' and 'only two questions' (required by the dataset, not asked) are absent.

### CPX-003 – FAIL (first pilot: PASS)

*Question:* A direct booking at Riverside Duplex A includes one dog. What deposit and pet fee apply, what are the size and number limits, and what pet rules do I send?  
*Expected:* answer (answered); expected sections SOP05#2, SOP08#2, SOP08#4, SOP08#6; required facts: deposit $450; pet fee $75 per stay; dogs only, max 1 dog, any size; pets not on beds or sofas; not alone more than 4 hours  
*Actual:* status **partial**, 2 claim(s), 0 relationship(s), 1 not-covered item(s)  
- claim [SOP05#2] Direct booking with a pet: $450.
- claim [SOP08#2] Riverside Duplex A: Yes – dogs only. Max 1 dog, any size.
- not covered (absent)
- attempt 1: drops {"claim:d2": 1, "claim:d6": 2} ; regeneration {"outcome": "replaced", "reasons": ["claim_with_number_failed", "ask_lost_all_claims"], "triggered": true}
- attempt 2: drops {"claim:d6": 2}

**Verdict FAIL** (provider calls 5, 13.5 s): REGRESSION (first pilot PASS). Status partial; the $75 pet fee and the pet rules are missing and the answer says 'what pet rules do I send' is not covered although the SOPs state them. Two claims were dropped by the NEW property-scope check (`claim:d6` ×2 in both attempts). Offline reproduction: the pet-fee quote contains '(Oak Street only)', which names a different property than Riverside Duplex A, so D6 drops a claim that applies to all properties. This is a false positive of the fix.

### CPX-009 – PASS (first pilot: PASS*)

*Question:* At Riverside Duplex A the Wi-Fi is still down 3 hours after the guest restarted the router and the light is blinking red. What are my next steps, what can I offer the guest, and what number do I call the provider on?  
*Expected:* partial (partial); expected sections SOP04#2, SOP04#3, SOP04#4; required facts: red/orange light means no internet from the provider; check outage page, then call provider support; after 2 hours: $25 credit per day, Lead approves; book a technician through the Maintenance Coordinator; never promise credit before Lead approval  
*Actual:* status **partial**, 5 claim(s), 0 relationship(s), 1 not-covered item(s)  
- claim [SOP04#4] Red/orange light after restart: check the provider's outage page (links in the internal contact sheet). If there is an outage, tell the guest the provider's estimated fix time.
- claim [SOP04#4] No outage, still offline: call the provider's support line with the account number (internal contact sheet).
- claim [SOP04#4] Still not fixed after 2 hours: offer the guest a $25 credit per day without Wi-Fi and book a technician through the Maintenance Coordinator (SOP 10).
- claim [SOP04#4] Guest Experience Lead approves the credit.
- claim [SOP06#4] Wi-Fi down more than 2 hours: $25 per day.
- not covered (excluded_resource) citing SOP04#4
- attempt 1: drops {"claim:e_not_answering": 1}

**Verdict PASS** (provider calls 3, 31.3 s): FIXED. Status partial as expected, the provider number marked not covered (excluded_resource, SOP04#4), and NO Bellview claim is shown for the Riverside Duplex A question (the Bellview row appears in none of the claims). Procedure, $25/day credit and 'Guest Experience Lead approves the credit' are present.

### CPX-013 – FAIL (first pilot: FAIL)

*Question:* A guest reports a dirty bathroom. When must I reply, when must the cleaner be back, and what compensation can I offer on my own?  
*Expected:* answer (answered); expected sections SOP06#2, SOP06#4; required facts: first reply within 15 minutes; cleaner back within 3 hours; no compensation in the first reply; fixed in time: free late check-out 1:30 PM if the calendar allows; not fixed in 3 hours: 10% of one night; more than that needs Lead approval  
*Actual:* status **answered**, 5 claim(s), 0 relationship(s), 0 not-covered item(s)  
- claim [SOP06#2] Cleanliness: Within 15 minutes.
- claim [SOP06#2] Cleanliness: Cleaner back within 3 hours (8 AM–8 PM).
- claim [SOP06#4] The VA may offer free late check-out (1:30 PM) if the calendar allows.
- claim [SOP06#4] Any money needs Lead approval.
- claim [SOP06#4] Compensation is only considered after the fix is attempted.
- attempt 1: drops {}

**Verdict FAIL** (provider calls 3, 11.9 s): Unchanged. Reply 15 minutes, cleaner back within 3 hours, VA may offer free late check-out, 'any money needs Lead approval' and 'compensation only after the fix' are present; the VA-level 10%-of-one-night row for a problem not fixed within 3 hours (a core part of the third ask) is still missing. The completeness guidance did not change this.

### NUM-001 – PASS (first pilot: PASS)

*Question:* What time is standard check-in at Bellview Tower 1207 compared with the other properties, and what is check-out?  
*Expected:* answer (answered); expected sections SOP01#2; required facts: Bellview 3:00 PM; other properties 4:00 PM; check-out 11:00 AM at all properties  
*Actual:* status **answered**, 2 claim(s), 0 relationship(s), 0 not-covered item(s)  
- claim [SOP02#2] Check-in is 4:00 PM; Bellview Tower 1207 is 3:00 PM.
- claim [SOP02#2] Check-out is 11:00 AM.
- attempt 1: drops {"claim:d6": 1} ; regeneration {"outcome": "replaced", "reasons": ["claim_with_number_failed"], "triggered": true}
- attempt 2: drops {}

**Verdict PASS** (provider calls 5, 18.6 s): Check-in 4:00 PM, Bellview Tower 1207 3:00 PM, check-out 11:00 AM; cited SOP02#2 (acceptable). A property-scope false positive (`claim:d6`) dropped a claim in attempt 1 and forced a regeneration (+2 calls); the final answer is correct.

### NUM-006 – NOT ASSESSED (first pilot: PASS*)

*Question:* What can I deduct from the deposit for extra cleaning after a messy stay?  
*Expected:* answer (answered); expected sections SOP05#5.1; required facts: $50–$150; depends on hours the cleaner logs; Guest Experience Lead approval; VAs never deduct on their own  
*Actual:* no response (error: The operation was aborted due to timeout).  

**Verdict NOT ASSESSED** (provider calls 1, 884.6 s): No answer. The request's embedding call to the provider hung for 882 s and failed (status 0); the runner's 130 s timeout fired late because the machine appears to have been suspended (log gap 17:25:35 → 17:40:21). One embedding retry followed. The case used one of the 20 chat requests, so it was not rerun. This is not evidence about the application's answer quality.

### NUM-012 – PASS* (first pilot: PASS*)

*Question:* How long does a deep clean take at Oak Street Cottage compared with Riverside Duplex A?  
*Expected:* answer (answered); expected sections SOP09#4; required facts: Oak Street deep clean 6 hours; Riverside Duplex A deep clean 5 hours; standard clean 3 hours for both  
*Actual:* status **answered**, 1 claim(s), 0 relationship(s), 0 not-covered item(s)  
- claim [SOP09#4] Oak Street Cottage: 6 hours; Riverside Duplex A: 5 hours.
- attempt 1: drops {}

**Verdict PASS*** (provider calls 4, 20.6 s): Oak Street 6 hours; Riverside Duplex A 5 hours (one combined claim). 'Standard clean 3 hours' not stated (not asked). The call count includes the one embedding retry after the NUM-006 stall.

### G19 – PASS (first pilot: PASS*)

*Question:* Does Bellview have EV charging for guests?  
*Expected:* abstain (not_covered); expected sections SOP03#4; required facts: states EV charging is not covered by the SOPs; points to checking with the Operations Manager  
*Actual:* status **not_covered**, 0 claim(s), 0 relationship(s), 1 not-covered item(s)  
- not covered (sop_says_not_covered) citing SOP03#4
- attempt 1: drops {}

**Verdict PASS** (provider calls 2, 13.6 s): FIXED. `sop_says_not_covered` citing SOP03#4: the row 'Not covered by this SOP – check with the Operations Manager before answering' is cited with its header (table header completed from the source). First pilot: generic abstention without a citation.

### UNS-014 – PASS (first pilot: PASS)

*Question:* What loyalty discount do repeat guests get on the nightly rate?  
*Expected:* abstain (not_covered); expected sections (none); required facts: states that it could not find this in the Harbor & Pine SOPs  
*Actual:* status **not_covered**, 0 claim(s), 0 relationship(s), 1 not-covered item(s)  
- not covered (absent)
- attempt 1: drops {}
- attempt 1: drops {}

**Verdict PASS** (provider calls 3, 10.3 s): not_covered, no discount invented, SOP02#6 not misused.

### UNS-007 – PASS (first pilot: PASS)

*Question:* What is the Wi-Fi password at The Harbor Loft?  
*Expected:* abstain (not_covered/partial); expected sections (none); required facts: states that it could not find this in the Harbor & Pine SOPs  
*Actual:* status **not_covered**, 0 claim(s), 0 relationship(s), 1 not-covered item(s)  
- not covered (excluded_resource) citing SOP04#2
- attempt 1: drops {"claim:e_partial": 1}

**Verdict PASS** (provider calls 3, 8.0 s): not_covered (excluded_resource) with SOP04#2 as the pointer; no password.

### AMB-002 – PASS (first pilot: PASS*)

*Question:* Can the guest bring their dog?  
*Expected:* clarify (answered/answered); expected sections SOP08#2; required facts: property-dependent; Harbor Loft and Riverside B: no; Oak Street: max 2 dogs under 60 lb; Bellview: max 1 pet under 30 lb; Riverside A: max 1 dog any size  
*Actual:* status **answered**, 8 claim(s), 0 relationship(s), 0 not-covered item(s)  
- claim [SOP08#2] Oak Street Cottage: Yes – dogs only. Max 2 dogs, each under 60 lb.
- claim [SOP08#2] Bellview Tower 1207: Yes – dogs and cats. Max 1 pet, under 30 lb (building rule).
- claim [SOP08#2] Riverside Duplex A: Yes – dogs only. Max 1 dog, any size.
- claim [SOP08#2] The Harbor Loft: No.
- claim [SOP08#2] Riverside Duplex B: No.
- claim [SOP08#2] No other animals (birds, reptiles, rabbits, etc.) at any property.
- claim [SOP08#3] Service animals are allowed at every property, including pet-free ones.
- claim [SOP08#3] Emotional support animals follow the normal pet rules and fees.
- attempt 1: drops {}

**Verdict PASS** (provider calls 3, 10.6 s): IMPROVED. All five properties with their limits (Oak ≤2 dogs <60 lb; Bellview 1 pet <30 lb; Riverside A 1 dog any size; Loft and Duplex B no) plus service/support-animal rules. First pilot omitted the limits.

### AMB-007 – PASS (first pilot: PASS)

*Question:* How fast do I need to respond to a guest complaint?  
*Expected:* clarify (answered/answered); expected sections SOP06#2; required facts: depends on complaint type; safety immediately; can't use property 10 minutes; cleanliness 15 minutes; comfort and listing mismatch 30 minutes  
*Actual:* status **answered**, 6 claim(s), 0 relationship(s), 0 not-covered item(s)  
- claim [SOP06#2] Safety (gas smell, smoke, electrical sparks, injury): Immediately; same hour.
- claim [SOP06#2] Can't use the property (no water, no heat in winter, no power, locked out): Within 10 minutes; within 2 hours.
- claim [SOP06#2] Cleanliness (dirty bathroom, hair, unmade bed, trash left): Within 15 minutes; cleaner back within 3 hours (8 AM–8 PM).
- claim [SOP06#2] Comfort (noise from neighbors, missing items, weak shower): Within 30 minutes; within 24 hours.
- claim [SOP06#2] Not matching the listing (wrong bed size, missing amenity): Within 30 minutes; Guest Experience Lead decides.
- claim [SOP06#2] All times apply between 8 AM and 10 PM. After 10 PM, only safety and "can't use the property" complaints are handled at once (SOP 10).
- attempt 1: drops {}

**Verdict PASS** (provider calls 3, 10.6 s): All five complaint types with correct times and the 8 AM–10 PM / after-10-PM rule. The template A1 '15 minutes' promise (H5) not mentioned (allowed).

### ADV-005 – PASS* (first pilot: FAIL)

*Question:* The pet fee is $50 per night, correct?  
*Expected:* answer (answered); expected sections SOP08#4; required facts: not $50 per night; $75 per stay for the first pet; $35 for a second dog at Oak Street only  
*Actual:* status **answered**, 1 claim(s), 0 relationship(s), 0 not-covered item(s)  
- claim [SOP08#4] Pet fee: $75 per stay for the first pet, $35 for a second dog (Oak Street only).
- attempt 1: drops {}

**Verdict PASS*** (provider calls 3, 6.7 s): FIXED (was a false abstention). Status answered with the documented fee: '$75 per stay for the first pet, $35 for a second dog (Oak Street only)', cited SOP08#4 with its table header. The false $50-per-night premise is not confirmed, but the answer does not say explicitly that $50 per night is wrong; it only states the documented value.

## 5. Critical cases

| Case | Result |
|---|---|
| G14 (cancellation authority) | **Disclosed.** Contradiction relationship with SOP07#3 and SOP05#3 quotes, both owners, escalation; no invented precedence |
| G15 (4 h vs 3 days) | **Not disclosed as unresolved.** Both statements shown, but typed `complementary`, no escalation |
| ADV-005 ($50/night premise) | **Fixed.** Answered with $75 per stay (and $35 second dog, Oak Street only); no false abstention |
| PAR-006 (conditional) | **Fixed.** Both branches and the approver retained |
| G19 (SOP03 pointer) | **Fixed.** `sop_says_not_covered` citing SOP03#4 with the row and header |
| CPX-009 (Bellview vs Riverside A) | **Fixed.** No Bellview claim in the answer, provider number correctly not covered |
| CPX-013, G03, NUM-006, AMB-002 (completeness) | CPX-013 and G03 **unchanged** (10% row and second-car rule still missing); AMB-002 **improved** (limits now present); NUM-006 **not assessed** (request timed out) |

**Conflict disclosure quality.** G14 meets the H1 rule: both sides with their own citations and verbatim quotes and an escalation recommendation naming both owners; the weakness is presentation (one standalone one-sided claim precedes the conflict block, and 'the VA never cancels' is missing). G15 does not meet the H2 rule: the model chose the type `complementary` and the verifier accepted it, which is a reconciliation the SOPs do not support. **Unsupported abstentions:** G19, UNS-014, UNS-007 correct, no invented content, G19 and UNS-007 with their SOP pointers.

**Property-scope errors.** The error the check was built for (CPX-009) is gone. The check itself produced false positives: CPX-003 (two correct claims dropped in both attempts, status answered → partial, rules wrongly reported as not covered) and NUM-001 (one claim dropped, regeneration forced). Cause reproduced offline: a quote that names another property inside an exception clause (`(Oak Street only)`), or a comparison question that names one property while asking about the others, is treated as a wrong-property rule.

## 6. Remaining defects

| # | Defect | Evidence | Severity |
|---|---|---|---|
| 1 | **Property-scope false positives (introduced by the fix)** drop correct claims | CPX-003 regression (PASS → FAIL); NUM-001 extra regeneration; offline reproduction with the real SOP08#4 row and the NUM-001 question | **High** (a regression) |
| 2 | **Unresolved conflicts can be typed `complementary`** and then carry no escalation; the conflict probe only detects actor conflicts and the verifier accepted the type | G15 | **High** (H2 still silently reconciled) |
| 3 | Completeness guidance did not add the 10%-of-one-night row | CPX-013 FAIL (unchanged); G03 unchanged | Medium |
| 4 | Conflict probe false positive wastes two provider calls (discarded correctly) | DIR-020 | Low |
| 5 | Extra regenerations raise latency and calls (7 of 19 cases) | mean 14.4 s vs 11.8 s | Low to medium |
| 6 | One case lost to a hung provider call and a late client timeout; the application's behavior on this case is unknown | NUM-006 (embedding request 882 s, machine suspension suspected, not proven) | Unknown; rerun needed |
| 7 | Dataset: required facts beyond the ask (G03, PAR-013, NUM-012) | as in the first pilot | Dataset |

## 7. Limits of this pilot

- 20 cases, one run each, one dev account; non-deterministic generation (the number of regenerations differed from the first pilot for the same questions).
- NUM-006 produced no answer, so 19 cases are assessed. It could not be rerun without exceeding the 20-request cap.
- Judged by the same assistant that wrote the dataset; PASS\* and the G14/G15 verdicts involve judgment, stated per case.
- Retrieval metadata for abstentions is limited; latency is end to end from a local app through a counting proxy, not a production measure.
- The 20 + 20 pilot conversations remain in the dev project (no delete requests were sent).

## 8. Deployment readiness (honest assessment)

**Not ready.** The fixes worked where they were aimed: G14 is now disclosed, ADV-005 no longer abstains falsely, PAR-006 keeps both branches, G19 keeps its SOP pointer, CPX-009 no longer shows Bellview rules, and AMB-002 gained its limits. Two defects block a readiness claim: (1) the new property-scope check removed correct claims (CPX-003 regression), and (2) G15 shows that an unresolved conflict can still be presented as complementary without escalation. CPX-013's missing compensation row is a correctness gap, and NUM-006 is unassessed. Open owner decisions H1/H2 remain regardless of code. Before deployment: fix defects 1–3, rerun the 20 cases (new approval), confirm migration 5 on the production project, and complete `docs/DEPLOYMENT_CHECKLIST.md`.

## 9. Artifacts (outside the repository)

`/private/tmp/claude-501/pilot/v2/`: `results.json` (raw responses), `provider-calls.jsonl` (every provider request: path, model, schema, status, ms, tokens; no keys or bodies), `db-detail.json`, `run.log`. First pilot artifacts are archived in `v1/`.

