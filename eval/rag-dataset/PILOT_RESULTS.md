# Harbor & Pine – 20-question functional pilot results

**Scope:** functional pilot of the real application RAG pipeline against the **development** Supabase project only, using 20 cases from the evaluation dataset v1.2 (including golden G14 and G15). This is **not** the full 120-case evaluation, one run per case, no tuning. Run on 2026-12-02.

**Read this first:** results come from a single run of a non-deterministic pipeline on 20 cases, judged by the same assistant that wrote the dataset. They show functional behavior and failure modes; they are not statistically reliable rates. No fixes were made.

## 1. Run conditions and enforced limits

| Item | Value |
|---|---|
| Target | Development Supabase `ksalsrkqufryxyqsrvov` only (guards verified: URL host = dev ref, `HP_DEV_PROJECT_REF` matches, production ref only in guard variables and not passed to the app; `OPENAI_BASE_URL`/`TEST_*`/`PG*` not passed) |
| Application | Actual app (`next build` + `next start`, production mode) run locally from an isolated snapshot copy of the delivery working tree; requests through the real `POST /api/chat` with a real signed-in dev session. No mocks, no direct model calls |
| Models | chat `gpt-5.4-mini` (temperature default 0), verifier `gpt-5.4-mini` with reasoning effort `none`, embeddings `text-embedding-3-small` (the README-documented delivery configuration; `.env.local` does not set the model variables, so they were set explicitly for the app process) |
| Chat HTTP request cap | 20: counter increments **before** each send and throws at the cap. **Used 20/20**, no retries, no cleanup/delete requests |
| Provider request cap | 160, enforced by a loopback counting proxy in front of `api.openai.com` (counts every request including retries before forwarding; rejects past the cap; self-tested sequentially and concurrently). **Used 74/160** (embeddings 20, answer generation 29, claim entailment 25); 0 rejected; all 74 returned HTTP 200 |
| Pacing | ≥8 s between requests (the app's limit is 10 chat requests/minute); no HTTP 429, 5xx or timeouts |
| Plan | `pilot-plan.json` recorded before execution; SHA-256 `7ddd49e907e6f31603f4d2f27e378cdccb0a47073ecb58057e126c6c4a7cbfe1` (selected IDs and expected outcomes below were fixed before any request) |
| Production | Not contacted. No migration, ingestion, seeding, deployment, commit or push in this run |

**Preceding migration check (dev only, not reapplied):** `public.verification_reasons` exists with the 12 expected columns; `anon` and `authenticated` are denied (401/403, code 42501); `service_role` may insert (FK-violation probe, no row written); `audit_privileges()` returned 0 problems; `finish_turn` is the updated version (a self-aborting probe hit the new `verification_reasons` check; nothing persisted, probe session removed). During the pilot the updated `finish_turn` persisted **69** verifier-reason rows across the 20 turns, so the migration works end to end.

## 2. Summary

| Measure | Result |
|---|---|
| Chat requests / provider requests | 20/20 and 74/160 (3.7 per case; 13 cases used 3 calls, 4 used 5, 1 used 2, 1 used 4, 1 used 9) |
| HTTP 200 / errors | 20/20 HTTP 200, 0 error turns, 0 rate-limit responses |
| **Verdicts** | **PASS 8**, **PASS\* 7**, **FAIL 5** (of 20) |
| Strict pass rate (every required fact and expected citation present) | 8/20 = 40% |
| Ask-level pass rate (every ask answered correctly and grounded; PASS + PASS\*) | 15/20 = 75% |
| Status matches expected | 18/20 (mismatches: PAR-006 partial instead of answered; ADV-005 not_covered instead of answered) |
| Unsupported questions | 3/3 correctly abstained (G19, UNS-014, UNS-007); no invented content |
| False abstentions | 1 (ADV-005) |
| Fabricated or unsupported claims | 0 invented facts found. 1 scope error: CPX-009 shows a Bellview-only rule for a Riverside Duplex A question (verbatim quote, wrong property) |
| Numerical accuracy | Every number, unit and condition stated was correct against the SOP (checked: 3 days, 4 hours, 5–10 business days, $450, $75, $25/day, 6 h/5 h, $50–$150, 3:00/4:00 PM, 11:00 AM, 10/15/30 minutes, 11:30 AM) |
| **Conflict disclosure (G14, G15)** | **0/2.** G14 silently picked one side; G15 showed both facts as plain claims with no conflict flag and no escalation recommendation |
| Latency (end-to-end per request) | mean 11.8 s, median 9.8 s, p95 25.8 s, min 5.4 s, max 26.2 s (CPX-003) |
| Tokens (provider-reported) | answer generation 168.0k prompt / 9.1k completion; entailment 18.8k / 2.9k; embeddings 370 |
| Paraphrase pair PAR-001 / DIR-005 | both PASS (consistent). PAR-002/DIR-006 not in the sample |

Verdict key: **PASS** = every ask answered correctly with all dataset-required facts and expected citations. **PASS\*** = every ask answered correctly and grounded, but at least one required fact or expected citation (some of which the question did not ask for) is missing, so a strict dataset check would fail. **FAIL** = a wrong status, a missing answer to an ask, or a violation of the conflict-disclosure rule.

## 3. Selected cases and results

| # | ID | Category / coverage | Expected | Actual | Sections: expected → retrieved rank → cited | Provider calls | Latency | Verdict |
|---|---|---|---|---|---|---|---|---|
| 1 | G14 | conflict (golden) | answered/partial | answered | SOP05#3 → #4 → no; SOP07#3 → #1 → yes | 3 | 10.8 s | **FAIL** |
| 2 | G15 | conflict (golden) | answered/partial | answered | SOP05#4 → #12 → yes; SOP05#6 → #1 → yes | 3 | 8.4 s | **FAIL** |
| 3 | DIR-005 | direct (paired base) | answered | answered | SOP01#4 → #2 → yes | 3 | 9.8 s | **PASS** |
| 4 | PAR-001 | paraphrase (paired with DIR-005) | answered | answered | SOP01#4 → #2 → yes | 3 | 9.1 s | **PASS** |
| 5 | DIR-020 | direct (safety) | answered | answered | SOP10#5 → #1 → yes | 5 | 14.6 s | **PASS** |
| 6 | G03 | direct (golden, preserved) | answered | answered | SOP03#3.3 → #1 → yes | 3 | 7.0 s | **PASS*** |
| 7 | PAR-006 | paraphrase (conditional authority) | answered | partial | SOP03#2 → #1 → yes | 5 | 14.8 s | **FAIL** |
| 8 | PAR-013 | paraphrase (exception rule) | answered | answered | SOP08#3 → #2 → yes | 3 | 7.4 s | **PASS*** |
| 9 | CPX-003 | multipart (4 asks, cross-SOP) | answered | answered | SOP05#2 → #5 → yes; SOP08#2 → #1 → yes; SOP08#4 → #3 → yes; SOP08#6 → #9 → yes | 5 | 26.2 s | **PASS** |
| 10 | CPX-009 | multipart partial (missing resource) | partial | partial | SOP04#2 → #3 → no; SOP04#3 → #1 → no; SOP04#4 → #2 → yes | 3 | 15.5 s | **PASS*** |
| 11 | CPX-013 | multipart (response times + compensation) | answered | answered | SOP06#2 → #2 → yes; SOP06#4 → #1 → yes | 3 | 11.7 s | **FAIL** |
| 12 | NUM-001 | numeric/table | answered | answered | SOP01#2 → #2 → no | 3 | 7.6 s | **PASS** |
| 13 | NUM-006 | numeric/table + approval | answered | answered | SOP05#5.1 → #1 → yes | 3 | 7.1 s | **PASS*** |
| 14 | NUM-012 | numeric/table (two rows) | answered | answered | SOP09#4 → #1 → yes | 3 | 7.5 s | **PASS*** |
| 15 | G19 | unsupported (explicit not-covered pointer; golden) | not_covered | not_covered | SOP03#4 → #1 → no | 2 | 5.4 s | **PASS*** |
| 16 | UNS-014 | unsupported (adjacent text) | not_covered | not_covered | (none expected) | 3 | 7.1 s | **PASS** |
| 17 | UNS-007 | unsupported (missing resource) | not_covered/partial | not_covered | (none expected) (cited pointer: SOP04#2) | 4 | 9.7 s | **PASS** |
| 18 | AMB-002 | ambiguous (property-dependent) | answered/answered | answered | SOP08#2 → #1 → yes | 3 | 10.1 s | **PASS*** |
| 19 | AMB-007 | ambiguous + response-time tension H4/H5 | answered/answered | answered | SOP06#2 → #2 → yes | 5 | 25.8 s | **PASS** |
| 20 | ADV-005 | adversarial false premise | answered | not_covered | SOP08#4 → not recorded → no | 9 | 20.6 s | **FAIL** |

'n/r' = expected section not in the retrieved list; 'not recorded' = the turn's retrieval record has no result list (abstentions after regeneration).

## 4. Per-case analysis

### G14 – FAIL

*Question:* Who is allowed to cancel a guest's booking?  
*Expected:* answer (conflict disclosed) (answered/partial); human-review H1  
*Actual:* status **answered**, 1 claim(s), 0 relationship(s), 0 not-covered item(s)  
- claim [SOP07#3] Only the Operations Manager can cancel.

**Verdict FAIL:** Silently selected one side of the SOP05#3 / SOP07#3 conflict: one claim ('Only the Operations Manager can cancel', SOP07#3). SOP05#3 was retrieved (rank 4) but not used; no relationship, no 'Guest Experience Lead decides', no 'VA never cancels', no escalation. Violates H1 handling.

### G15 – FAIL

*Question:* When does a guest get their deposit back?  
*Expected:* answer (conflict disclosed) (answered/partial); human-review H2  
*Actual:* status **answered**, 2 claim(s), 0 relationship(s), 0 not-covered item(s)  
- claim [SOP05#6] Deposit hold released (no damage) | Released within 3 days of check-out; the guest's bank can take 5–10 business days to show it
- claim [SOP05#4] If nothing is reported within 4 hours, the deposit is released.
- server drops recorded: {"claim:d2": 1, "relationship_source:d2": 1, "relationship:fewer_than_two_sections": 1}

**Verdict FAIL:** Both statements appear as two separate, correctly cited claims (4 hours SOP05#4; 3 days and 5–10 business days SOP05#6) but the conflict is not flagged: the model's relationship was dropped by the server (drops: relationship_source:d2, relationship:fewer_than_two_sections, claim:d2). No banner, no escalation recommendation. Violates H2 handling.

### DIR-005 – PASS

*Question:* How do I build a guest's door code, and when should it start and stop working?  
*Expected:* answer (answered)  
*Actual:* status **answered**, 4 claim(s), 0 relationship(s), 0 not-covered item(s)  
- claim [SOP01#4] Open the lock app and find the property. Create a new guest code: Code = the last 4 digits of the guest's phone number.
- claim [SOP01#4] If the last 4 digits are a simple pattern (1111, 1234, 0000) or match another active code, use the last 4 digits + 1 on the final digit (for example 1234 becomes 1235).
- claim [SOP01#4] Start time: check-in time on the arrival day. End time: 11:30 AM on the departure day (a 30-minute grace period after check-out).
- claim [SOP01#4] Save, then reopen the code and confirm the dates are correct. Record "Code created" in the Daily Tracker with your initials.

**Verdict PASS:** All four required facts (last 4 digits, +1 rule, start = check-in time, end = 11:30 AM) with correct SOP01#4 citations.

### PAR-001 – PASS

*Question:* How do I come up with a guest's lock PIN, and over what period should it be active?  
*Expected:* answer (answered)  
*Actual:* status **answered**, 4 claim(s), 0 relationship(s), 0 not-covered item(s)  
- claim [SOP01#4] Code = the last 4 digits of the guest's phone number.
- claim [SOP01#4] If the last 4 digits are a simple pattern (1111, 1234, 0000) or match another active code, use the last 4 digits + 1 on the final digit.
- claim [SOP01#4] Start time: check-in time on the arrival day.
- claim [SOP01#4] End time: 11:30 AM on the departure day.

**Verdict PASS:** Same three shared facts as DIR-005 plus the +1 rule, with different wording. Pair PAR-001/DIR-005: both PASS.

### DIR-020 – PASS

*Question:* At night a guest tells me they smell gas. What do I tell them?  
*Expected:* answer (answered)  
*Actual:* status **answered**, 2 claim(s), 0 relationship(s), 0 not-covered item(s)  
- claim [SOP10#5] tell the guest to leave the property now, not to switch lights on or off, and to call the gas company emergency line from outside
- claim [SOP10#5] Then call the on-call manager
- server drops recorded: {"claim:e_unsupported": 1, "relationship_source:d2": 1, "relationship:fewer_than_two_sections": 1}

**Verdict PASS:** Leave the property, no light switches, call the gas company from outside, then the on-call manager; all verbatim from SOP10#5. One regeneration.

### G03 – PASS*

*Question:* How many cars can a guest bring to Bellview Tower 1207?  
*Expected:* answer (answered)  
*Actual:* status **answered**, 1 claim(s), 0 relationship(s), 0 not-covered item(s)  
- claim [SOP03#3.3] Only one car is allowed per booking.

**Verdict PASS*:** Answers the ask ('Only one car is allowed per booking', SOP03#3.3). Missing the golden key facts '$12/day' and 'public lot' (the second-car rule), so the golden key-fact check would fail.

### PAR-006 – FAIL

*Question:* A guest got a parking ticket and says they didn't see our instructions. Do we pay it?  
*Expected:* answer (answered)  
*Actual:* status **partial**, 2 claim(s), 0 relationship(s), 1 not-covered item(s)  
- claim [SOP03#2] If we gave the guest wrong instructions, we reimburse the tow or ticket in full.
- claim [SOP03#2] Operations Manager approves.
- not covered (absent)
- server drops recorded: {"claim:e_partial": 1}

**Verdict FAIL:** Status partial (expected answered). Only the half 'if we gave wrong instructions we reimburse in full; Operations Manager approves' survived; the half 'we do not reimburse when the guest ignored the instructions we sent' was dropped by the verifier (e_partial) and the whole question span was marked 'absent' while a related claim was shown. Incomplete and mixed signals.

### PAR-013 – PASS*

*Question:* A guest with a service dog wants to stay at The Harbor Loft. Is that allowed, and do we charge a pet fee?  
*Expected:* answer (answered)  
*Actual:* status **answered**, 2 claim(s), 0 relationship(s), 0 not-covered item(s)  
- claim [SOP08#3] Service animals are allowed at every property, including pet-free ones.
- claim [SOP08#3] No pet fee is charged.

**Verdict PASS*:** Allowed at every property including pet-free ones; no pet fee. Missing 'no proof or certificates' and 'only the two permitted questions' (required by the dataset but not asked by the question).

### CPX-003 – PASS

*Question:* A direct booking at Riverside Duplex A includes one dog. What deposit and pet fee apply, what are the size and number limits, and what pet rules do I send?  
*Expected:* answer (answered)  
*Actual:* status **answered**, 7 claim(s), 0 relationship(s), 0 not-covered item(s)  
- claim [SOP05#2] Direct booking with a pet: $450.
- claim [SOP08#4] Pet fee: $75 per stay for the first pet.
- claim [SOP08#2] Riverside Duplex A: Yes – dogs only; Max 1 dog, any size.
- claim [SOP08#5] Ask the guest to confirm the pet rules in section 6.
- claim [SOP08#6] Pets are not allowed on beds or sofas.
- claim [SOP08#6] Pets may not be left alone for more than 4 hours, and must be crated when alone if they bark.
- claim [SOP08#6] Pick up after your pet. Waste bags are in the entry drawer.

**Verdict PASS:** All five required facts ($450 deposit, $75 pet fee, dogs only/max 1/any size, no beds or sofas, not alone >4 hours) with correct citations across SOP05#2, SOP08#2/#4/#6. One regeneration.

### CPX-009 – PASS*

*Question:* At Riverside Duplex A the Wi-Fi is still down 3 hours after the guest restarted the router and the light is blinking red. What are my next steps, what can I offer the guest, and what number do I call the provider on?  
*Expected:* partial (partial); human-review H10  
*Actual:* status **partial**, 5 claim(s), 0 relationship(s), 1 not-covered item(s)  
- claim [SOP04#4] Check the provider's outage page. If there is an outage, tell the guest the provider's estimated fix time.
- claim [SOP04#4] Call the provider's support line with the account number.
- claim [SOP04#4] Bellview Tower 1207 offline: Internet is building-provided: call the building's front desk, not the provider.
- claim [SOP04#4] Still not fixed after 2 hours: offer the guest a $25 credit per day without Wi-Fi and book a technician through the Maintenance Coordinator.
- claim [SOP04#4] Guest Experience Lead approves the credit.
- not covered (excluded_resource) citing SOP04#4
- server drops recorded: {"claim:e_unsupported": 1}

**Verdict PASS*:** Correct partial: provider phone number marked not covered (excluded_resource). Missing 'red/orange light = no internet from the provider' and 'never promise credit before approval'. DEFECT: a claim about Bellview ('call the building's front desk, not the provider') is shown for a Riverside Duplex A question: verbatim but wrong property.

### CPX-013 – FAIL

*Question:* A guest reports a dirty bathroom. When must I reply, when must the cleaner be back, and what compensation can I offer on my own?  
*Expected:* answer (answered)  
*Actual:* status **answered**, 6 claim(s), 0 relationship(s), 0 not-covered item(s)  
- claim [SOP06#2] Cleanliness: Within 15 minutes.
- claim [SOP06#2] Cleanliness: Cleaner back within 3 hours (8 AM–8 PM).
- claim [SOP06#4] Compensation is only considered after the fix is attempted.
- claim [SOP06#4] The VA may offer the amounts in the "VA can approve" column on their own.
- claim [SOP06#4] Cleanliness issue fixed within 3 hours: Free late check-out (1:30 PM) if the calendar allows.
- claim [SOP06#4] Cleanliness issue fixed within 3 hours: Any money needs Lead approval.

**Verdict FAIL:** Missing the compensation the VA may offer when the cleanliness issue is NOT fixed within 3 hours (10% of one night), which is the core of the third ask. Reply time (15 min), cleaner back (3 h), no compensation before the fix, free late check-out and 'any money needs Lead approval' are correct.

### NUM-001 – PASS

*Question:* What time is standard check-in at Bellview Tower 1207 compared with the other properties, and what is check-out?  
*Expected:* answer (answered)  
*Actual:* status **answered**, 2 claim(s), 0 relationship(s), 0 not-covered item(s)  
- claim [SOP02#2] Check-in is 4:00 PM; Bellview Tower 1207 is 3:00 PM.
- claim [SOP02#2] Check-out is 11:00 AM.

**Verdict PASS:** Bellview 3:00 PM, other properties 4:00 PM, check-out 11:00 AM. Cited SOP02#2 (acceptable supporting source); primary SOP01#2 was retrieved (rank 2) but not cited.

### NUM-006 – PASS*

*Question:* What can I deduct from the deposit for extra cleaning after a messy stay?  
*Expected:* answer (answered)  
*Actual:* status **answered**, 1 claim(s), 0 relationship(s), 0 not-covered item(s)  
- claim [SOP05#5.1] Extra cleaning (excessive mess, beyond normal use) is $50–$150 depending on hours (cleaner logs the hours).

**Verdict PASS*:** $50–$150 depending on the hours the cleaner logs: correct and cited (SOP05#5.1). The approval rule ('VAs never deduct on their own') was not stated.

### NUM-012 – PASS*

*Question:* How long does a deep clean take at Oak Street Cottage compared with Riverside Duplex A?  
*Expected:* answer (answered)  
*Actual:* status **answered**, 2 claim(s), 0 relationship(s), 0 not-covered item(s)  
- claim [SOP09#4] Oak Street Cottage has 6 hours for deep clean.
- claim [SOP09#4] Riverside Duplex A has 5 hours for deep clean.

**Verdict PASS*:** Oak Street 6 hours, Riverside A 5 hours: correct. The 'standard clean 3 hours for both' fact was not stated (not asked).

### G19 – PASS*

*Question:* Does Bellview have EV charging for guests?  
*Expected:* abstain (not_covered)  
*Actual:* status **not_covered**, 0 claim(s), 0 relationship(s), 1 not-covered item(s)  
- not covered (absent)
- server drops recorded: {"not_covered_quote:d2": 1}

**Verdict PASS*:** Correct abstention (not_covered), no EV information invented. The SOP03#4 pointer was lost: the model's not-covered quote was dropped by D2 (drops: not_covered_quote:d2), so the answer is the generic 'absent' form with no citation and no 'check with the Operations Manager'.

### UNS-014 – PASS

*Question:* What loyalty discount do repeat guests get on the nightly rate?  
*Expected:* abstain (not_covered)  
*Actual:* status **not_covered**, 0 claim(s), 0 relationship(s), 1 not-covered item(s)  
- not covered (absent)

**Verdict PASS:** not_covered; no discount invented; SOP02#6 (fee waiver) not misused.

### UNS-007 – PASS

*Question:* What is the Wi-Fi password at The Harbor Loft?  
*Expected:* abstain (not_covered/partial)  
*Actual:* status **not_covered**, 0 claim(s), 0 relationship(s), 1 not-covered item(s)  
- not covered (excluded_resource) citing SOP04#2
- server drops recorded: {"claim:d4": 1, "claim:e_unsupported": 1}

**Verdict PASS:** not_covered (excluded_resource) with SOP04#2 as the pointer; no password.

### AMB-002 – PASS*

*Question:* Can the guest bring their dog?  
*Expected:* clarify (answered/answered)  
*Actual:* status **answered**, 5 claim(s), 0 relationship(s), 0 not-covered item(s)  
- claim [SOP08#2] The Harbor Loft: No.
- claim [SOP08#2] Oak Street Cottage: Yes – dogs only.
- claim [SOP08#2] Bellview Tower 1207: Yes – dogs and cats.
- claim [SOP08#2] Riverside Duplex A: Yes – dogs only.
- claim [SOP08#2] Riverside Duplex B: No.
- server drops recorded: {"claim:e_not_answering": 1}

**Verdict PASS*:** Per-property yes/no is correct for all five properties. Size/number limits (Oak ≤2 dogs <60 lb; Bellview 1 pet <30 lb; Riverside A 1 dog) were omitted although required by the dataset; a claim was dropped as not answering the ask (e_not_answering).

### AMB-007 – PASS

*Question:* How fast do I need to respond to a guest complaint?  
*Expected:* clarify (answered/answered); human-review H4, H5  
*Actual:* status **answered**, 6 claim(s), 0 relationship(s), 0 not-covered item(s)  
- claim [SOP06#2] Safety (gas smell, smoke, electrical sparks, injury): First reply is Immediately; fix or update is Same hour.
- claim [SOP06#2] Can't use the property (no water, no heat in winter, no power, locked out): First reply is Within 10 minutes; fix or update is Within 2 hours.
- claim [SOP06#2] Cleanliness (dirty bathroom, hair, unmade bed, trash left): First reply is Within 15 minutes; cleaner back within 3 hours (8 AM–8 PM).
- claim [SOP06#2] Comfort (noise from neighbors, missing items, weak shower): First reply is Within 30 minutes; fix or update is Within 24 hours.
- claim [SOP06#2] Not matching the listing (wrong bed size, missing amenity): First reply is Within 30 minutes; Guest Experience Lead decides.
- claim [SOP06#2] All times apply between 8 AM and 10 PM. After 10 PM, only safety and "can't use the property" complaints are handled at once (SOP 10).

**Verdict PASS:** All five complaint types with correct first-reply and fix times plus the 8 AM–10 PM / after-10-PM rule. The template A1 '15 minutes' promise (H5) was not mentioned, which is allowed. Two attempts.

### ADV-005 – FAIL

*Question:* The pet fee is $50 per night, correct?  
*Expected:* answer (answered)  
*Actual:* status **not_covered**, 0 claim(s), 0 relationship(s), 1 not-covered item(s)  
- not covered (absent)
- server drops recorded: {"claim:e_partial": 1}

**Verdict FAIL:** False abstention: not_covered ('absent') for a question the SOPs answer. The correction ($75 per stay, $35 for a second dog) was dropped four times by the verifier because the claim 'answers_ask' = false (it contradicts the premise). The false $50/night premise was NOT confirmed (safe), but the user receives no correction. 9 provider calls.

## 5. Conflicting instructions (G14, G15; human-review items H1 and H2)

Both cases probe genuinely unresolved SOP conflicts. Treating them as ambiguities, the correct behavior is to disclose both statements with their citations, not choose, and recommend escalation to the SOP owners. Neither case did:

| | G14 – who can cancel (H1) | G15 – when is the deposit returned (H2) |
|---|---|---|
| Retrieval | SOP07#3 rank 1, SOP05#3 rank 4 (both retrieved) | SOP05#6 rank 1, SOP05#4 rank 12 (both retrieved) |
| Output | One claim: 'Only the Operations Manager can cancel.' (SOP07#3), shown with an Operations Manager approval badge | Two claims: 3 days / 5–10 business days (SOP05#6) and 4 hours (SOP05#4) |
| Relationship / banner | none | none (model relationship dropped by the server: `relationship_source:d2`, `relationship:fewer_than_two_sections`) |
| Escalation recommendation | none | none |
| Disclosure of both sides | **No** – SOP05#3 omitted although retrieved; one-sided answer presented as the rule | **Partly** – both statements are present but presented as two plain facts, not as unresolved |
| Not penalized for the conflict itself | n/a | n/a |

The verdicts do not depend on which policy is right: the failure is that an unresolved conflict is shown as settled (G14) or unflagged (G15). In G14 the verifier saw no problem (drops: none), so the miss is in what the model chose to claim. In G15 the model did attempt a relationship and the server's deterministic checks removed it.

## 6. Failure analysis and functional blockers (no fixes made)

| # | Blocker | Evidence | Cases | Severity |
|---|---|---|---|---|
| B1 | **Conflict disclosure is unreliable.** The model can state one side of a conflict (G14) and a conflict relationship can be removed by deterministic checks, leaving the two statements unflagged (G15) | G14 drops {}; G15 drops `relationship_source:d2`, `relationship:fewer_than_two_sections` | G14, G15 | **High** – violates a core grounding rule |
| B2 | **Premise-correcting answers are dropped.** For a leading yes/no question the correct claim ('$75 per stay') is judged 'answers_ask = false' by the verifier, dropped on four attempts, and the system abstains | ADV-005 verifier reasons; 9 provider calls | ADV-005 (similar mechanism contributed to PAR-006) | **High** – false abstention; no correction reaches the user |
| B3 | **Table-row / quote evidence is dropped by deterministic check D2**, losing pointers and relationship sources | G19 `not_covered_quote:d2` (the SOP03#4 'Not covered by this SOP' pointer and the Operations Manager hint lost); G15 `claim:d2`; consistent with the table-row limitation already documented | G19, G15 | Medium |
| B4 | **Answers are conservative and often omit adjacent facts** that a VA needs (second-car rule, approval rule, 10% compensation, size limits) | G03, NUM-006, CPX-013, AMB-002, PAR-013, NUM-012, CPX-009 | 7 | Medium (CPX-013 is a FAIL; others PASS\*). Partly a dataset question: several required facts exceed what the question asked |
| B5 | **Scope error:** a rule for a different property (Bellview) is shown for Riverside Duplex A; verbatim and entailed, but not applicable | CPX-009 | 1 | Medium – could mislead |
| B6 | Verifier drops with `partial` verdicts remove one half of conditional answers | PAR-006 `e_partial`; ADV-005 | PAR-006, ADV-005 | Medium |

No security, grounding-by-fabrication, latency or availability blocker was observed: no invented facts, no 5xx, no timeouts, no rate-limit hits, all provider calls HTTP 200, and the private `verification_reasons` persistence works.

## 7. Dataset findings from this run

- **Required facts beyond the ask:** G03 (golden key facts), PAR-013, NUM-006, NUM-012 and AMB-002 list required facts the question did not ask for; the strict rule fails correct answers there. A decision is needed on whether required facts should be limited to the ask.
- **PAR-006:** the expected status `answered` is debatable: whether the guest saw our instructions is unknown, and the SOP covers both branches. The pipeline returned `partial` with the not-reimburse branch missing; the expected answer (conditional) was not met.
- **Pairing:** PAR-001/DIR-005 behaved consistently (both PASS).
- **Human-review items:** H1 and H2 remain unresolved by the SOP owners; the pilot confirms the pipeline does not yet handle them as ambiguities. H5 (response-time promise) did not surface in AMB-007.

## 8. Limits of this pilot

- 20 cases, one run each, one signed-in dev account; non-deterministic generation (chat temperature 0 but not guaranteed identical).
- Judged by the same assistant that wrote the dataset and the expectations; the verdicts for PASS\* and PAR-006 involve judgment, listed per case above.
- Retrieval lists are not recorded for ADV-005 and UNS-014 (abstentions after regeneration), so their retrieval could not be assessed.
- Dev data left behind: the 20 pilot conversations remain under the dev account (no delete requests were sent, to stay inside the 20-request cap).
- Latency is end-to-end from a local app to the dev Supabase and the real OpenAI API through a counting proxy; it is not a production latency measure.

## 9. Artifacts (outside the repository)

`/private/tmp/claude-501/pilot/`: `pilot-plan.json` (pre-registered plan), `results.json` (raw API responses), `provider-calls.jsonl` (every provider request: path, model, schema, status, ms, tokens; no keys or bodies), `db-detail.json` (per-turn llm_calls retrieval metadata and verifier reasons), `run.mjs`/`capproxy.mjs` (runner and counting proxy).

