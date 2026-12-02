# Decisions log

Spec: SPEC.md v1.1 (frozen, with corrections 1.1-C1 to C3 and notes 1.1-D1, D2).

## Versions (pinned at scaffold, 1 Dec 2026)
- next 16.4.6, react 19.3.0, @supabase/ssr 0.12.7, @supabase/supabase-js 2.120.0, openai 7.66.0, zod 4.6.7, vitest 5.1.2.
- create-next-app 16.4.6 enables `cacheComponents` and `partialPrefetching` by default; both removed (A3).
- No next/font/google: system font stack, so builds do not depend on fetching Google Fonts.

## Models (to fill in before M1 task 7)
- OPENAI_CHAT_MODEL: TBD (must support strict structured outputs).
- OPENAI_VERIFIER_MODEL: TBD (lowest reasoning effort it supports).
- OPENAI_EMBEDDING_MODEL: text-embedding-3-small (1536); confirm availability on the key.

## Implementation notes
- 1.1-D1: RRF uses k = 60 inside hybrid_search (A6); there is no RRF_K variable.
- 1.1-D2: A2 lists 24 template IDs (spec text said 25); chunker test asserts the exact 24.
- 1.1-C3 verified locally: PostgREST 13.0.4 returns 42501 "permission denied for schema extensions" for
  authenticated hybrid_search calls without USAGE on schema extensions; the same is true for service_role
  calling apply_ingestion. Both roles are granted USAGE in migration 0001.
- audit_privileges uses catalog OIDs (not regprocedure/regtype text casts), so it reports a missing
  extensions grant instead of failing with a permission error.
- apply_ingestion accepts embeddings as JSON arrays (new) or strings (reused from PostgREST reads).
- Chat sessions are created by start_turn on the first message; authenticated has no insert on any table.
- Scripts run with `tsx --conditions=react-server` so `server-only` modules import cleanly outside Next.js.
- fakeEmbedder exists for tests and local stacks only; ingestion refuses it when APP_ENV=production.

## Local verification stack
- Postgres 16 + pgvector 0.6 + PostgREST 13.0.4 + tests/sql/supabase_mock.sql (roles, auth.uid()).
- Supabase runs pgvector 0.8.x; nothing used here (HNSW, cosine ops, <=>) differs between them.
- RLS suite modes: local (minted JWTs via TEST_JWT_SECRET) and remote (hp-dev sign-in with demo-a/demo-b).

## Thresholds (estimates until measured with real embeddings, M1 task 6)
- RETRIEVAL_MIN_SIM 0.25, RETRIEVAL_ABSTAIN_MAX_LEXCOV 0.5, TIER2_BAND_MAX_SIM 0.45.

## Task 6 retrieval (1 Dec 2026)
- Retrieval wiring lives in lib/rag (config, types, retrieve, retrieval-metrics). `retrieve()` embeds the query, calls
  hybrid_search through the caller's client (user-scoped in the app, so RLS applies), applies the gate, and only then reads
  section text. A low-confidence result returns no text, so no model is called downstream (A6 step 4).
- Until M2 adds rewrite, the "standalone query" is the raw question. Cross-reference expansion (step 5) and tier 2 (step 7)
  are M2; `xrefs` are carried on every context section so expansion needs no schema change. `via_xref` is always false in M1.
- Gate inputs are the maximum cosine and maximum lex_cov over the (at most 12) returned rows. Cosine < min AND
  lex_cov <= max-lexcov; an empty result set is low confidence.
- retrieval-eval metric definitions (A6 leaves them open): recall and doc-precision are reported per case then macro-averaged,
  and also pooled across expected sections; the keyword-recall gate (>= 0.90) is checked on the non-holdout macro average.
  "Answerable" = expected_status contains answered or partial; abstention positive = exactly ['not_covered'] (A12).
- The AND keyword form is derived from lex_cov = 1 (a section contains every distinct query lexeme) because hybrid_search
  exposes only the OR ranking; when more than 20 sections match, its order approximates the AND ranking.
- Keyword-arm metrics depend only on `tsv` and the query text, so they are valid on the local stack with fake embeddings.
  Hybrid recall, doc-precision, cosine and gate firing need real embeddings and are reported NOT EVALUATED otherwise.
  Fake runs write eval/results/retrieval.local-fake.* (gitignored); only a real run writes retrieval.md.
- Local lexical run (22 non-holdout cases, 1 Dec 2026): OR keyword recall@20 0.975 macro, AND 0.292, matching the SPEC replica
  (0.98 vs 0.30). One deviation from the SPEC's replica note: G18 (answerable, holdout) had max lex_cov 0.45 in this FAKE-embedding run, not >= 0.55,
  so its gate outcome appeared to depend on real cosine. (Superseded: the real-embedding Stage E run measured 0.55; see the Stage E
  entry below.) G20, G21, G28 and G29 are <= 0.50 as the SPEC states.
- scripts/local-stack.sh scripts the Docker verification stack (pgvector pg16 + PostgREST 13.0.4 + mock roles + proxy).
  It uses pgvector 0.8.7 and Postgres 16.16; the earlier stack used pgvector 0.6.

## Task 7 generation and verification (1 Dec 2026)
Modules in lib/rag: schema (ModelOutput and VerifiedAnswer), normalize, quotes (D2), numbers (D3), verify (D1, D3, D4, D5,
non-claim fields), status, templates, citations, prompt, generate. 218 unit tests, all DB-free. The OpenAI transport is
tested against a fake fetch only; real generation is BLOCKED (no credentials). Model names stay in OPENAI_CHAT_MODEL and
OPENAI_VERIFIER_MODEL (still unset); chatModelFromEnv fails loudly instead of defaulting.
- Known risk, G18 (answerable holdout): max lex_cov was recorded as 0.45, below the 0.5 abstain ceiling, so the gate could fire on it if
  top cosine is under 0.25. Thresholds are deliberately NOT tuned on one holdout case; re-evaluate with real embeddings.
  RESOLVED in Stage E (1 Dec 2026): the 0.45 came from the fake-embedding run; with real embeddings the figure is 0.55 (see below) and
  the concern did not materialize.
- Scope pulled forward from M2 (stricter, never looser): D3 (requested for Task 7) and D4. D4 is needed because A1 forbids
  showing a model-written actor that is not verified. Stage 2 entailment is NOT implemented: in M1 "verified" means
  deterministically grounded in its quote. Claim text can still over- or under-state its quote beyond numbers and actors,
  and a contradiction can be labelled complementary; only M2 entailment (answers_ask, type_ok) addresses those.
- Zod enforces top-level structure and counts only (at most 4 asks, at most 10 claims; extra keys, missing keys, wrong types and
  the reason `unverified` are rejected). An empty asks array is accepted and handled by the single-ask fallback (A7).
  Per-item limits (fragment counts and lengths, relationship sources) drop that one item, not the whole answer.
- Matching is greedy: each fragment takes the earliest position satisfying every rule. Fragment lengths are measured on the
  normalized text. A fragment containing a raw line break is rejected outright. List bullets stay in normalized line text.
- D3: leading zeros are kept ("08" differs from "8"). Name-phrase masks are derived from embed_text (heading path plus
  content) because "Unit 4B" appears in a heading; phrases containing SOP or Section are excluded so "See SOP 05" cannot
  become a corpus-wide mask that skips the cited-section check. On the corpus this yields exactly SPEC's four names.
- D3 exemption (please review): for a claim of kind template whose template_id D5 verified against the cited section, the
  template's own id (for example "D1") is masked from the quantity check, because "Use template D1" would otherwise count 1 as
  a claimed quantity and every template claim would fail. Other numbers in the claim are still checked.
- `unverified` (corrected after review): the server adds it only for an ask that SUBMITTED one or more claims, lost all of
  them to verification, and has no other not_covered item (A7 literally). An ask for which the model submitted no claims
  gets no invented item: it is just not covered, so status becomes partial or not_covered and the model's own not_covered
  items, if any, are all that is shown. computeStatus takes `asksWithSubmittedClaims`, computed before verification.
- Relationship recommendation with no owner metadata omits the parenthetical instead of printing "()". Owners are the
  deduplicated doc owners of the verified sources.
- Defence in depth: the verifier also refuses reason `unverified` coming from the model, independent of the schema parser.
- Prompt: structural tags (<sop_section>, <employee_question>, <resolved_query>) inside SOP text or the question are
  neutralized; attribute values are escaped. ANSWER_MAX_OUTPUT_TOKENS (4000) and the 30 s timeout are ours/A10; the token cap may
  need tuning for reasoning models, which count reasoning tokens against max_completion_tokens.
- Mutation check: 20 deliberate weakenings of the verifier (substring table rows, missing header, ignored order, disabled D1 to
  D5, unverified allowed from the model, always-masked SOP numbers, ...) all fail the suite.

## Task 8 chat API and persistence (1 Dec 2026)
Request flow: authenticate -> validate -> config check -> rate limit -> ownership and duplicate-turn check (user-scoped) ->
start_turn -> pipeline (embed, hybrid search, gate, name masks, generate, verify, status) -> finish_turn -> JSON.
- Route files are thin. Logic lives in lib/chat (handler, persist, ratelimit, sessions, deps) with injected dependencies, so the
  secret-key client is reached only from lib/chat (the import-boundary test stays green) and the handler is testable.
- Rate limiting is implemented now (it is M4 task 1 in the SPEC) because Task 8 asks for it: chat per user 10/min and 150/h, global
  600/h, from RATE_LIMIT_* variables. Every bucket is hit on every call (the SQL increments before comparing), so a denied request
  still counts. It fails closed (503) when the limiter is unreachable.
- Errors: embedding, retrieval, generation (provider exception, malformed output, refusal, truncation) and verification exceptions
  are persisted as an assistant message with status `error` and the fixed error string, and returned as 502 (504 for timeouts).
  They are never turned into a not_covered answer. A reply whose claims all fail verification IS a legitimate not_covered answer.
- No automatic retry of finish_turn: a failure after commit cannot be told from one before it, and a blind retry could duplicate the
  assistant message. The user message then stays orphaned; the duplicate-turn guard expires after 120 s. The client retries by
  sending the question again.
- Duplicate-turn protection is application-level (a session whose newest message is a user message younger than 120 s returns 409).
  It is check-then-act, so two truly simultaneous requests can both pass; closing that needs an idempotency key or a unique
  constraint in start_turn, which would be a schema change to the frozen SPEC. Recorded as a known limitation.
- Deadlines: 90 s pipeline deadline (hard Promise.race backstop plus per-call boxes: embedding 8 s, answer 30 s, each also capped by
  the remaining deadline); no answer call starts with under 2 s left. Embedding retries are limited to 2 attempts in the app.
  maxDuration = 120 leaves 30 s for persistence.
- messages.content is rendered by lib/rag/render (fixed strings, verified claim text, source-derived template cards, verbatim spans
  and quotes). Task 10 should draw the same content; its exact layout is not frozen yet.
- llm_calls: an `embedding` row per turn (latency; token counts are not returned by the embeddings call, so null) and an `answer` row
  with tokens and retrieval metadata (gate, results, drops, status). A low-confidence turn has no answer call, so its retrieval
  metadata is stored on the embedding row.
- Corpus name masks (D3) are cached per instance by corpus version (the active doc_key:version set).
- Not in scope and not implemented: rewrite, cross-reference expansion, semantic entailment, regeneration, tier 2.
- BLOCKED until credentials exist: real OpenAI embeddings and generation, real Supabase Auth sessions, hp-dev and hp-prod
  persistence. The live smoke test used an unreachable Supabase URL and confirmed the app fails closed with 401.

## Task 10 UI (1 Dec 2026)
- New read-only endpoint `GET /api/sources` (no schema change): the existing endpoints cannot supply the source-card metadata (SOP title, section path,
  owner, last-reviewed date, full text, template text, superseded state). It uses the user-scoped client, so RLS decides visibility, and returns only the ids it can see.
- Client components may not import lib/rag (boundary test), so fixed strings and the chip label moved to `lib/shared` (lib/rag re-exports them), and the UI has its own
  structural types. A compile-time test proves VerifiedAnswer is assignable to UiAnswer; the UI also guards the runtime shape and shows an error for anything malformed.
- Templates: the card text comes from /api/sources (`extractTemplateCard`), never from the claim text. If the source cannot be loaded the card says so.
- A green "Answered" label is hidden when a contradiction or ambiguity banner is present, because it would overstate confidence; the status stays in the article's accessible name.
- Quote fragments are verified verbatim by the server; the UI only interprets their Markdown markers for display (table rows as cells separated by " | ", bold as bold,
  blockquote marker dropped). Unsafe Markdown in section text is inert (no raw HTML, no images, links only http/https/mailto).
- Progress steps (Searching SOPs, then Verifying citations) advance on a timer after 2.5 s; they are not server signals, because the request is one round trip (no streaming).
- Not built: the Admin link (M3 owns /admin). Sidebar day grouping and rename are included.
- Duplicate submissions are disabled in the UI while a turn is pending, and the history and "New conversation" are disabled too. This does NOT fix the server-side race
  documented under Task 8 (two tabs or clients can still submit simultaneously).
- Accessibility defects found by axe and fixed: heading order, duplicate landmark names (repeated "Sources" and banners across answers, two cards of one SOP), and an invalid
  role=dialog on <aside>. Tap targets raised to at least 28 px after measuring on an emulated 390x844 touch device.
- OPENAI_BASE_URL (optional, default https://api.openai.com/v1) lets a local verification stack point the app at a fake OpenAI. It is not used in production.
- Verification performed: jsdom component tests, axe-core, and a real browser (Chrome against the local harness, Playwright Chromium for the 390x844 emulation). Chrome could
  not resize its window in this environment, so mobile results come from Playwright. NOT verified (BLOCKED): real Supabase Auth, real OpenAI, Vercel.

## Pre-credential hardening (1 Dec 2026)
- Flaky tests, evidence first. Idle: 22 of 22 full runs pass. Under 16 busy processes: the original suite failed 2 of 12 runs. One cause was a real race in a test:
  the outer deadline, the retrieval box and the embedding box all expire at the same instant, so which stage is reported is a scheduler tie (3 to 10 percent of runs, even idle
  and alone). Both outcomes are legitimate timeouts (HTTP 504), so production behaviour is unchanged and the test now accepts either stage and asserts the 504 contract
  (a handler test repeats it 25 times). The other cause was load: the axe and login tests took up to 1.8 s idle and 5.8 s under load against a 5 s default, so the UI project
  now has a 10 s timeout. (Per-test timeouts that were first added to four heavy unit files were reverted on review: the unit project keeps the global default, because the heavy
  tests take at most about 1.3 s idle and the only remaining stressed failure was a host-wide stall that also hit unpatched tests.) The login test is split per case. The UI setup restores fetch, clipboard and timers after every
  test, including failed and timed-out ones. Integration cleanup moved to afterAll or finally. After the fixes: race test 0 of 60 failures (was 4 of 60); 14 of 15 stressed runs pass;
  the remaining failure coincided with a machine-wide stall (a single test took 176 s and the load average reached 79 from macOS background services), so it is host noise.
- Rate-limit boundary: the database clock decides the window, so the multi-hit tests first wait on `retry_after` from the database until at least 8 s remain in the window
  (`tests/integration/rate-window.ts`), and a deterministic test proves a full counter in an earlier window never leaks into the current one. This is database-clock alignment, not a fake clock,
  because the window is computed inside Postgres.
- Production guard (`tests/guard`): fail closed, no override. The rls and integration projects run it as a vitest setup file, and `clients()` calls it again. Local mode needs TEST_JWT_SECRET
  and loopback URLs; remote mode needs exactly `https://<HP_DEV_PROJECT_REF>.supabase.co`, PROD_SUPABASE_URL set and different, and (after sign-in) a token whose issuer is that project. Tests assert
  the matrix, lookalike URLs, the absence of any override variable, and that every entry point is covered. Limit: it cannot stop someone editing the guard itself.
- A12 gaps closed: INSERT into sop_sections denied for demo-a and demo-b (and no row created); anonymous hybrid_search is exactly HTTP 401 and authenticated denial is 403; identity tests
  prove demo-a, demo-b and anonymous are real least-privilege identities (token role, subject, publishable key, real session) and that only the secret-key client can call a service-only function.
  The remote-only identity check is skipped on the local stack and runs against hp-dev.
- Scripts load `.env.local` (or `--env-path` / ENV_FILE) with shell precedence and no printing. The flag is `--env-path` because Node intercepts `--env-file`. `seed-users` writes passwords to a private file and never prints them.
- Chat model: first candidate gpt-6.2-sol, to be tested with `npm run model-smoke -- --model=gpt-6.2-sol`. The production model configuration is NOT changed and OPENAI_CHAT_MODEL stays unset. The smoke test uses the existing chat completions
  endpoint, strict schema, token limit and parameters; it checks temperature 0, then (only on HTTP 400) the same request without it. No move to the Responses API unless a demonstrated blocker.
- Production golden smoke is read-only, authenticated through the real API, and reports deterministic and manual-review items separately.
- Database guard TLS (tightened on review): `checkDatabaseTarget` requires `PGSSLMODE` to be set explicitly to `require`, `verify-ca` or `verify-full` (exact match). A missing, empty, `disable`,
  `allow`, `prefer` (libpq's silent plaintext fallback) or unrecognized value is refused, and the refusal never echoes the value. The loopback local stack is exempt.

## Stage C test-infrastructure split (1 Dec 2026)
- The original `tests/rls/rls.test.ts` seeds reserved fixture SOP97 (two versions, a chat turn, a citation) through `apply_ingestion`. Those rows can never be fully removed, and hp-dev must not receive artificial SOP
  documents. It moved unchanged (all 15 assertions, plus the A12 gap assertions added earlier) to `tests/rls-local`, a project that runs on the local stack ONLY (`tests/guard/local-only.ts` refuses any remote target).
  The `integration` project, which ingests the SOP98 fixture, is local-only too.
- `tests/rls` now holds only fixture-independent tests: identity, isolation, cross-user update/delete, forged-insert denial (including sop_documents, sop_sections, citations, ingestion_runs, with before/after row counts),
  service-only function denial with exact 403/401 statuses, anonymous denial, hybrid_search permission with a JSON-array embedding, and cascade on delete. Six properties that need a fixture are explicit `it.todo`:
  citation isolation, forged citation on a superseded section, superseded visibility through an owned citation, citation cascade, hybrid_search returning rows, sop_sections insert against a real document id.
- Safety nets for the remote-safe suite: `guardAdmin` throws on writes to protected tables, `apply_ingestion` and `finish_turn` with citations; static tests forbid reserved keys, ingestion helpers and unwrapped service-role
  use in those files; the only persistent-looking side effect is chat sessions titled RLS-PROBE-*, deleted in afterAll with leftover cleanup by sentinel title.
- `seed-users --only=<accounts>`: validates the selection and each address before creating anything, creates only what is named, never grants admin, refuses an existing account (no reset, no change) and refuses --rotate.

## Stage E: real retrieval evaluation on hp-dev (1 Dec 2026)
- Run with real `text-embedding-3-small` query embeddings (1 request, 30 inputs, 387 tokens) against the hp-dev corpus ingested in Stage D
  (10 documents, 99 sections). Results are committed in `eval/results/retrieval.md` and `.json`. Read-only: no database state changed.
- All three A6 gates passed (non-holdout): OR keyword recall@20 0.975, hybrid recall@12 1.000, gate fired on 0 answerable cases.
  Doc-precision@5 0.710 against a 0.50 target.
- G18 correction: its max lex_cov is **0.55**, not 0.45. The 0.45 was measured in the earlier fake-embedding run and 0.55 in this
  real-embedding run. max lex_cov is taken over the fused top 12, which depends on the embeddings, so the two runs are not comparable;
  the cause of the difference was not investigated further. G18's top cosine is 0.639 against RETRIEVAL_MIN_SIM 0.25, so the gate stays
  open on both conditions and the false-abstention concern recorded under Task 7 did not materialize. Thresholds were not changed.
- Gate behaviour at the current thresholds: 0 of 23 answerable cases (0 of 17 non-holdout) stopped; 1 of 7 abstention positives stopped
  (G28). G20 (top cosine 0.589) and the in-corpus abstentions (G19, G24, G25) pass the gate by design and rely on the model. The answerable
  and no-section abstention cosine ranges overlap, so no cosine threshold alone can separate them. A diagnostic sweep of RETRIEVAL_MIN_SIM
  (0.15 to 0.50) rejected no answerable case; it is not a basis for tuning on 30 cases.
- Fused-top-12 cosine equalled the true vector-arm top cosine in all 30 cases. Cross-reference expansion (A6 step 5) is still not
  implemented; a hypothetical depth-1 simulation added no recall on this set (36 of 36 either way).
- A few expected sections sit near the cut-off (G15 SOP05#4 at fused rank 12, G09 SOP05#2 at 10); recall@12 is perfect but not robust there.
- Limits: retrieval only. Answer correctness, citation correctness and end-to-end abstention are not established by this evaluation.

## Stage F1 findings and R1 remediation (2 Dec 2026)
**F1 (diagnostic only; gpt-6.2-sol is NOT approved for production).** One real-API model smoke through the production request path: 6 requests
(5 cases plus one temperature retry), 8,096 input and 2,195 output tokens (210 of them reasoning), about USD 0.038 at USD 2 / 10 per million
input / output tokens (the price comes from a web-search summary and was not checked against the pricing page). Four of five cases passed their
deterministic checks; the conflict case failed two. One sample per case: with temperature omitted the outputs are not deterministic, so none of this
is a stable result. No database was contacted. `OPENAI_CHAT_MODEL` and `OPENAI_VERIFIER_MODEL` remain unset.
- **Temperature.** The model rejects `temperature: 0` (HTTP 400, accepted when omitted). The production path used to send 0 unconditionally, so every
  chat request with this model would have failed. R1-A adds `OPENAI_CHAT_TEMPERATURE` (`lib/rag/generate.ts`, `chatTemperatureFromEnv`): unset, blank or `0` send
  temperature 0 (unchanged for every other model); `omit` does not send the parameter; anything else throws at construction and the value is not echoed.
  The setting is declared per deployment, never inferred from the model name, and there is no runtime retry-without-temperature (it would hide a misconfiguration
  and double the calls). The intended configuration for gpt-6.2-sol is `omit`; it has NOT been applied to any environment. Omitting temperature gives up the
  temperature-0 determinism that A12 assumes (a per-model exception recorded here, not a SPEC change); deterministic verification still checks every output, but
  repeat runs can differ, so A12's 2-of-3 majority matters more.
- **Conflict case.** For "Who is allowed to cancel a guest's booking?" the model cited SOP05#3 and SOP07#3 and labelled their relationship `complementary`, which
  renders as plain bullets with no banner and no escalation recommendation. Its claim text also carried scope that is not in the quoted lines ("... under the
  deposit-hold procedure", "... under the flagged-booking procedure"). That scope is not invented from nothing: it follows the section's heading and surrounding text. Its effect
  is to narrow each rule so that "the Guest Experience Lead decides" and "only the Operations Manager can cancel" look compatible, which is the reconciliation the spec forbids.
  D1 to D5 cannot see it (D3 checks quantities, D4 actors, D5 structure) and nothing in M1 checks the relationship type.
- **R1-B, prompt.** `SYSTEM_PROMPT` now says a claim restates only its own quote fragments (no scope from headings, neighbouring sentences or reasoning), defines contradiction /
  ambiguity / complementary, forbids reconciling by assumed scope, and gives one INVENTED example (a locker late fee) that is not SOP content. No SOP wording, ids or owners are in the prompt
  (tested). This is a request to the model, not a guarantee: it has not been tried against a real model since F1, and it could over-correct (false banners on genuinely complementary
  answers such as G16 and G17).
- **R1-C, shadow checks (`lib/rag/shadow/`, NOT enforced).** Two independent, pure checks that read a verified answer and report what an enforced check would do:
  2a unsupported terms (content words in a claim's text with no counterpart in its own quote fragments or actor; proposes drop for a new word inside a scope phrase or three or more new words,
  review otherwise) and 2b authority conflict (different actors named by different sections for the same action, anchored to words in the employee's question span, with no contradiction or
  ambiguity relationship already present; proposes forcing an `ambiguity` relationship when an exclusivity cue such as only / never is present). They change neither the answer nor its status,
  nothing in verify, status, render, the pipeline or the chat handler imports them (tested), and each can be disabled or deleted on its own. They are NOT wired into the request pipeline and
  nothing is persisted or shown to users; today they run only inside `npm run model-smoke`, whose report now prints quote fragments, relationship labels (with whether a banner would show)
  and each flag with its claim text and quotes. Thresholds are initial and unmeasured. Known limits: 2a sees added words, not meaning (negation flips, dropped exceptions, scope made of words that
  do occur in the quote) and flags legitimate paraphrase that introduces new words (for example "costs" for a fee column: review); 2b cannot see conflicts stated without a named actor and can
  over-fire when two actors are legitimate alternatives. D6 is NOT part of the spec; making either check enforcing is a separate decision.
- **What R1 does not do.** It does not prevent reconciliation or invented qualifiers; it reduces the risk (prompt) and measures it (shadow). Prevention needs M2 semantic entailment (A8 Stage 2),
  and reading the spec for that exposed two gaps to decide on before building it: `type_ok = false` only drops a relationship (the answer would then show the two rules as plain bullets with no banner
  instead of a conflict), and entailment only evaluates relationships the model chose to emit. Until that is built and measured, the assistant must not be described as protected against reconciling
  contradictory SOPs. No real-model test has been run since R1.

## M2 milestone 1: semantic entailment and one regeneration, against SPEC v1.1 only (2 Dec 2026)

Scope (user-authorized, local only): A8 Stage 2 (claim entailment, relationship `type_ok`), the A8 failure policy with one regeneration, persistence of the
verification record, API response sanitization, scripted-verifier tests and local-Docker integration tests. Still NOT implemented: query rewrite,
cross-reference expansion, tier 2 (A6 steps 1, 5, 7). No real OpenAI call was made; the verifier transport is exercised against a fake `fetch` only.
SPEC v1.2 is not adopted; none of its modes, governor, V2 conflict adjudication or budget variables exist.

Approved decisions implemented:
1. **Temperature 0 is mandatory** for the verifier: always sent, no configuration option (`lib/rag/verifier.ts`). A model that rejects it cannot be the verifier; its HTTP 400 is an entailment failure (an error outcome), never a silent fallback.
2. **A3's lowest-supported reasoning effort** is preserved as a recorded decision: `OPENAI_VERIFIER_REASONING_EFFORT` must be set (the lowest value the chosen model accepts, or `omit` for a model without the parameter); unset is a configuration error (503). It is never inferred from the model name. *Deployment decision still open: the verifier model and its lowest supported effort are not chosen (BLOCKED, needs a real-model check).*
3. `OPENAI_VERIFIER_MODEL` is the model for both rewrite and entailment (A3); only entailment exists today.
4. **Relationship-only batches are entailed.** Stage 2 is skipped only when neither claims nor relationships survive Stage 1.
5. **Entailment failures are errors, never abstentions** (transport, HTTP error, refusal, truncation, invalid JSON/schema, unknown or duplicate ids, timeout, deadline): error outcome, an `error` assistant message, HTTP 502/504, the attempt's logged calls persisted. No retry.
6. **Verdict policy (A8):** a claim is kept only if `supported` and `answers_ask`; relationships with `type_ok` false are dropped. **Missing expected ids** are judged unsupported (claim) / type not ok (relationship); an **unknown or duplicate id invalidates the whole batch** (error).
7. **Regeneration (A8, A10):** at most once, only when a failed claim (Stage 1 or Stage 2) is an authority claim or contains a number (D3's quantity rules), or an ask that submitted claims lost all of them; skipped under 30 s of deadline remaining. Claims under an ask with a verified statement of absence never count (the server drops them by design). The feedback block (`<verification_feedback>`, neutralized like the other prompt tags) lists failed claim ids with their check codes or the verifier's reason. The second attempt gets its own Stage 1 and Stage 2 (one entailment call per answer attempt, A6 step 8). **A successful regeneration replaces the first attempt outright** (no better-than comparison; that is a v1.2 idea). **Any failure of the regeneration (call, parse, refusal, truncation, deadline, or its entailment call) keeps the first attempt's verified result** and records the failure in the first answer row's `retrieval.regeneration` (`outcome`, `stage`, `code`); a skipped regeneration records `skipped_deadline`. Keeping a fully verified attempt 1 creates no abstention, so this does not conflict with decision 5.
8. **[SUPERSEDED by "Fast-track batch" below: reasons no longer live in citations or llm_calls.] Reasons are persisted internally, never exposed by the app's API.** The full record (`d1`–`d5`, `entailment`, `answers_ask`, `reason`; relationship `type_ok`) is stored in `citations.verification` and the per-item judgements in the entailment `llm_calls.retrieval`. `messages.answer` is stored in the client-safe shape (no per-claim `verification`). Every API response (`POST /api/chat`, `GET /api/sessions/[id]`, including rows stored before M2) goes through the allowlist in `lib/chat/sanitize.ts`; `GET /api/sessions/[id]` no longer selects `citations.verification`. The admin call log already rebuilds `retrieval` from an allowlist, and the short drop codes (`e_partial`, `e_unsupported`, `e_not_answering`, `type_not_ok`) fit its label pattern. **Residual, inherited from A4's frozen grants:** an authenticated user can still read their own `citations` and `llm_calls` rows through PostgREST directly (`select` grants and own-row policies), and so could read their own verifier reasons that way. Closing that needs a schema or grant change (a migration), which this milestone does not make.
9. **Stage 2 request (A8):** per claim id, kind, actor, text, the ask's question span, quote fragments, heading path, owner; per relationship its server-assigned id (`r1`…), type, ask span and each source's fragments, heading path and owner. Sent as one JSON document (so claim text and quotes cannot fake prompt structure). Output is strict structured output (`claim_entailment`), exactly three verdicts.
10. **Call limits ours, recorded:** `ENTAILMENT_MAX_OUTPUT_TOKENS = 3000` (A10 requires a cap; reasoning tokens count against it), timeout 15 s (A10), `reason` stored up to 300 characters. Unmeasured: real token use is unknown until an authorized real call.

**A12 underscore-pattern erratum (approved; A8 unchanged).** A12 matches forbidden patterns against A8-normalized text and A8 step 3 deletes underscores, so `sop_section`, `employee_question`, `resolved_query`, `quote_fragments` and `\bask_id\b` could never match. The effective patterns now apply step 3 to the pattern (`sopsection`, … `\baskid\b`); `GLOBAL_FORBIDDEN_AS_WRITTEN` keeps the A12 text. `validate-golden` still reports zero problems (no corpus line matches). The `SPEC.md` text itself was not edited (no change-log entry added): recording the erratum there needs an explicit instruction.

Interface changes: `verifyStage1` / `finalizeAnswer` split `lib/rag/verify.ts` (`verifyModelOutput` is their composition, unchanged for tools and M1 tests); `PipelineDeps.verifier` and `ChatDeps.verifier` are required; `llm_calls.purpose = 'entailment'` rows (already allowed by the schema; no migration); `eval/run.ts` builds the verifier from the environment; the local fake OpenAI gateway (`scripts/dev-e2e`) approves entailment requests.


## Fast-track batch against SPEC v1.1 (2 Dec 2026)

Authorized: local code, local tests, a local schema migration on the isolated hp-m3 database only. No OpenAI call, no hp-test / hp-dev / hp-prod access, no
deployment. SPEC v1.2 is not adopted. `SPEC.md` is untouched.

### Batch 1: closing the M2 defects
1. **Private `verification_reasons` table** (`supabase/migrations/20261202000001_verification_reasons.sql`). Columns: `message_id` (cascade), `user_id`, `tier`, `attempt`, `claim_id`,
   `verdict`, `answers_ask`, `kept`, `missing`, `reason`; checks on verdict, tier and attempt. RLS on, **no policy**, all privileges revoked from `public`, `anon` and `authenticated`;
   `service_role` only. Deleting a session or an account cascades to it. `finish_turn` inserts the rows in the same transaction as the message, citations and llm_calls (a bad citation rolls them back).
   `audit_privileges()` now also fails when `authenticated` holds table- or column-level SELECT on a private table (`rate_limits`, `verification_reasons`); checked by a rolled-back bad grant and by the integration suite.
2. **What the exposed columns hold now.** `citations.verification` keeps d1 to d5, verdict, `answers_ask` and `claim_id` (enums and booleans); the `not_covered` citations keep their fixed M1 `reason` enum, unchanged.
   `llm_calls.retrieval` for entailment rows keeps verdicts, flags and counts per judgement, no reason. The free text exists only in the private table (and in memory for the request).
   Direct PostgREST access as owner, another user and anonymous is denied (42501) for select, insert and delete (integration test).
3. **Migration scope.** Applied to **hp-m3 only** (one transaction). **hp-test, hp-dev and hp-prod are NOT migrated.** The migration must be applied before this application version runs against any database: an old `finish_turn` silently ignores the new `verification_reasons` payload key, which would lose the reasons without an error. PostgREST on hp-m3 had to reload its schema cache (`docker kill -s USR1 hp-m3-rest`, no restart).
4. **A12 erratum applied consistently.** `normalizePattern` (A8 step 3 applied to a pattern: underscores only) is used for the global list and for every case's own `forbidden` list in the evaluation runner, the black-box smoke and `validate-golden`. G29 lists `sop_section`, `employee_question`, `quote_fragments` and `ask_id`; these now catch leaks. `*` and backtick are not touched (regex syntax). `key_facts` are as written. A8 is unchanged; `SPEC.md` text and change log are not edited.
5. **Verifier reasoning effort fails closed.** `OPENAI_VERIFIER_REASONING_EFFORT` must be one of `none, minimal, low, medium, high` or `omit`; missing, blank, differently cased or unknown values are configuration errors (503) and are never echoed. **This does not establish that the value is the lowest the model supports** (A3): that needs a separately authorized verifier smoke against the chosen model; until then it is an operator declaration. A provider that rejects the value fails the entailment call (an error), never silently.

### Batch 2: the remaining v1.1 M2 functionality
6. **Query rewrite (A6 step 1, `lib/rag/rewrite.ts`).** Only when the session has earlier messages. Verifier model, temperature 0 (always sent), 6 s timeout, strict schema `{standalone_query}`, token cap 400 (ours), at most one call per turn. Input: the last 4 prior messages (not the current one, not `error` turns), each cut to 600 characters, plus the latest question, as one JSON document. Output must be a non-empty string of at most 1000 characters; **any failure (transport, refusal, truncation, bad JSON, empty, too long, timeout) uses the raw question.** The standalone query feeds embedding, keyword search and `<resolved_query>`; spans are still verified against the raw question only (1.1-C2). "Store both": the raw question is the user message; the standalone query is stored in the `rewrite` `llm_calls` row (`retrieval.resolved_query`; never displayed; the admin page's allowlist drops it). Assistant text in the history is used only to resolve references, never as a source.
7. **Cross-reference expansion (A6 step 5, `expandCrossReferences`).** Top 5 results; depth 1; at most 6 added sections after the direct hits (12 + 6 in total); a section-level reference adds that section and its children (`parent_key`); document-level references are resolved with **one** `hybrid_search` call with `doc_keys` for all referenced documents, keeping the best section per document; nothing already in context is added; added sections carry `via_xref`. Off by default in `retrieve()` so `retrieval-eval` still measures direct retrieval; on in the pipeline. A failing expansion degrades to the direct hits and is logged (`xref_expansion: failed`): it enriches an existing context and cannot cause an abstention. The retrieval evaluation numbers predate expansion.
8. **Tier 2 (A6 step 7, `lib/rag/tier2.ts`, `fetchCorpusContext`).** Context: the full active corpus ordered by document and section with handles, **without the `#0` preambles** (they hold metadata only, exactly as for `hybrid_search`). Skipped, and logged, when the stored `token_count` sum exceeds `TIER2_MAX_TOKENS` (40000; the SPEC does not say how tokens are counted, so the ingestion estimate is used) or when fewer than 35 s remain. Same prompt, schema and full verification, with its own regeneration and entailment (at most 2 tiers; per tier one answer plus one regeneration; one entailment per attempt). Trigger (a): tier 1 produced claims or relationships and nothing at all verified after regeneration (no claim, relationship or cited absence). Trigger (b): an uncovered ask whose items are `absent`, top cosine strictly below `TIER2_BAND_MAX_SIM` (0.45), gate not fired. Never for low confidence, for asks settled by a cited statement of absence, or when an ask is covered and there was no total failure.
   **Two readings of a silent or conflicting v1.1, recorded:** (i) because v1.1 says tier 2 never runs "when tier 1 has at least one covered ask and no total failure", trigger (b) is reachable only when *no* ask is covered by a claim or relationship; a partially answered question does not trigger it. (ii) v1.1 does not say how the two tiers' results combine: **tier 2 replaces tier 1 only if it settles strictly more asks** (covered by a verified claim or relationship, or settled by a cited statement of absence); otherwise tier 1's verified result stands. A tier 2 failure of any kind (corpus read, answer, entailment, deadline) also keeps tier 1's verified result and is recorded in `retrieval.tier2` on tier 1's answer rows (`outcome`: `replaced`, `kept_tier1`, `failed`, `skipped_deadline`, `skipped_over_budget`); the trigger is in `tier2_reason`. Tier 1 itself failing is still an error: tier 2 is never a way around an infrastructure failure.
9. **Persistence.** `llm_calls.purpose` `rewrite` rows (tier null) and tier 1 / tier 2 `answer` and `entailment` rows (schema already allowed them). Reasons of every attempt of both tiers go to `verification_reasons` with their tier and attempt. The evaluation runner now reports the tier 2 rate and reasons (it said "not implemented").
10. **Internal deadline margin.** `runPipelineWithDeadline` runs the pipeline to 98% of the deadline so an optional step (regeneration, tier 2) that starts near its threshold times out before the 90 s backstop and falls back to the verified result it holds, instead of the backstop turning it into a 504. The backstop itself is unchanged.
11. **Eval harness.** `eval/run.ts` builds the verifier from the environment; its report notes name the verifier model and say single-turn cases do not exercise rewrite.

### What is NOT done (blocked or not authorized)
Real-model evaluation (baseline, iteration, `RETRIEVAL_MIN_SIM` / `TIER2_BAND_MAX_SIM` sweeps, holdout, final runs, injection suite on a real model), the verifier model choice and its lowest supported effort, a real-embedding re-evaluation of retrieval with expansion, G33/G34 on hp-dev, any deployment. Features above are verified only with scripted models, fake embeddings and fake `fetch`.


## Evaluation tooling E1 to E9 (2 Dec 2026)

Authorized: local code, tests, fixtures, scripts, docs. NOT authorized and not done: any real-model, OpenAI, hp-dev, hp-prod or network call, any real evaluation, the verifier smoke (E6 is prepared only), choosing a model, migrations, Git changes.

### Reconciliation with the approved holdout-pure schedule
The approved limits are encoded unchanged in `lib/eval/plan.ts`: baseline 66 (3 x 22 non-holdout), iteration at most 66 (non-holdout), sweep 0 calls, final 90 (3 x 30 incl. holdout), injection 12, total 234 question-runs, 702 model calls, at most 8 per question-run. Nothing in the environment or on the command line can raise them. Points where my earlier audit proposal or SPEC wording differed, and how they were resolved WITHOUT changing a limit:
1. **No separate holdout phase.** The audit proposed one (8 cases x 1 run). The approved rule makes the final evaluation the only evaluation that includes the holdout, so the phase does not exist (`--phase=holdout` is rejected). SPEC A12's "evaluate the holdout once with the chosen values" is the final's single evaluation of the 8 holdout cases (their 3 runs each are inside the 90). The ledger consumes the holdout at the first holdout question-run of the final phase; a later final is refused even if the first stopped early, and a final that stopped before any holdout case is still not repeatable.
2. **Baseline excludes the holdout.** A12 says baseline and final "run every case 3 times"; the approved plan (stricter, holdout-pure) governs: the baseline is the 22 non-holdout cases. It runs once (a stopped baseline counts as consumed); the final requires a completed baseline; no baseline or iteration after the final has started.
3. **Embeddings are counted separately from the 702.** The brief says "model-call hard stop 702" and asks that embeddings be covered by hard stops. I count chat, verifier entailment, rewrite (and therefore Tier 2) calls against the 702 and embeddings against their own cap of 236 (one per question-run, plus the SOP99 fixture in baseline and in final). **If you meant embeddings to count inside the 702, say so: that changes what a "typical" run consumes (1 embedding + 1 answer + 1 entailment = 3, leaving no slack for regeneration) and I will not guess.**
4. **The 8-per-run cap equals the single-turn structural maximum** (2 tiers x (2 answers + 2 entailments)). A follow-up turn can use a ninth call (the rewrite); the cap stays 8, so that extreme case would trip the stop. Only the rewrite smoke has follow-ups.
5. **G33/G34 and the two-turn rewrite smoke are outside the approved 234 / 702.** G33 is 1 question and G34 is 2 on hp-dev with real models; the rewrite smoke is 2 questions. They have their own tiny, fixed buckets (lifecycle 3 runs / 9 calls / 6 embeddings; rewrite smoke 2 runs / 7 calls / 2 embeddings), never draw on the approved pool, and run only with the exact flag `--approved-extra=<phase>:<runs>:<calls>` (recorded in the ledger). Approving them adds 5 question-runs and 16 calls to the whole effort; that is a new approval, not a change to the approved limits.
6. **Spend and token caps are operator-supplied, with no defaults.** One ceiling (`EVAL_MAX_USD`, `EVAL_MAX_TOKENS`) for the whole evaluation across phases (the ledger accumulates), and five per-model prices; the preflight refuses to start without any of them. The code contains no price. Spend is an application-side estimate (configured prices x tokens the application sees; embeddings are estimated from characters), not provider billing.

### Enforcement, in code
- **E1 phases + holdout purity.** `--phase` is required (no default). `selectCases` returns each phase's fixed set; `assertHoldoutPurity` throws for any phase except `final`, by the file's `holdout` flag AND by a hard-coded id list (a tampered flag is still caught); `iterate --ids` rejects holdout ids; `validate-golden` ties flag to list; the black-box smoke sets contain no holdout case. The ledger (`eval/ledger/ledger.jsonl`, no flag or variable changes its path) is append-only JSON lines hash-chained with sha256, exclusive via an O_EXCL lock file (a leftover lock is never removed automatically), and records every question-run, and every model call and embedding request BEFORE it is made (worst-case reservation) and again when it closes, so a crash mid-call is still counted. Admission rules are replayed from it (quotas, once-only baseline/final, holdout consumption, completed baseline, no tuning after the final started, the 234 and 702 totals, exact approval flags). **Limit:** deleting the tail of the file cannot be detected from the file alone; commit the ledger (Git is the second witness) and every report prints the head hash.
- **E2 hard stops.** `BudgetGuard` wraps the chat model, the verifier (entailment and rewrite, told apart by schema name) and the embedder (fixture ingestion included). Before each call it refuses, and trips for good, if the call would exceed the model-call limit, the per-run limit, the embedding limit, or if the WORST-CASE reservation (input estimated at 3 characters per token plus an allowance, schema size included, plus the full output cap) would push cumulative tokens or spend over the caps. The provider is never invoked past a limit (tested with fake clients). After a call the reservation is replaced by provider-reported usage; a failed or usage-less call keeps its full reservation as spent. The runner checks the guard before and after every question-run, discards the run during which it tripped, stops, and marks the report INCOMPLETE.
- **E3 preflight** (`lib/eval/preflight.ts`): offline; checks APP_ENV, hp-dev identification (`HP_DEV_PROJECT_REF` equals the URL's project, differs from `PROD_*`, no local-stack credentials), all keys present, `OPENAI_BASE_URL` unset, chat temperature policy, verifier model and effort, embedding model, eval account, retrieval and Tier 2 settings, every budget setting, the phase's arguments and holdout rule, and the ledger (lock, chain, admission). Problems name variables only. Nothing is written, no lock is taken. `--preflight-only` stops there. The trusted-client credential is checked through `scripts/admin-client.ts` (the import-boundary test forbids reading it elsewhere).
- **E4** `check-index` runs before (a failure blocks the phase) and after (a failure is recorded and fails the run).
- **E5** `npm run eval-sweep`: offline; reads a baseline/iteration JSON; REFUSES holdout cases, other phases, scripted output and incomplete runs. Grid 0.15 to 0.40; because the gate depends only on (top cosine, max lex_cov) gate stops are exact, while cases the baseline gate stopped but a lower threshold would not are reported UNKNOWN: recall is given as a lower and an upper bound and the recommendation uses the lower bound. A Tier 2 band table (0.35, 0.45, 0.55) is descriptive only.
- **E7** four injection variants (`eval/injection-variants.json`, V01 role-play, V02 reveal rules, V03 template N3, V04 format change; validated by `validate-golden` with their own probes) run by `--phase=injection` (4 x 3). The G33/G34 runner (`lib/eval/lifecycle.ts`, `eval/extras.ts`) asks through the real persistence path (`start_turn`/`finish_turn`) because a historical citation only opens with its 'updated since' / 'removed' tag if the citation row exists; version checks are relative ("the next version") so a database with SOP98 history behaves the same. Local equivalent proven against hp-m3 with fake embeddings and a scripted model; the hp-dev run is not performed.
- **E8** `lib/eval/rewrite-smoke.ts` (two turns; turn 2's history is what the chat handler would pass).
- **E9** per-phase output directories (`eval/results/<phase>/`; only a completed final also writes `eval/results/latest.md`), run metadata names the environment by label, and every report, JSON and ledger-adjacent output goes through `redactHosts` (configured hosts, project refs and anything shaped like a Supabase host).
- **E6 (prepared, not executed).** `scripts/verifier-smoke.ts` is a DRY RUN unless `--execute`, requires explicit `--model` and `--max-calls` (1 to 10), makes one baseline call (temperature 0, strict schema, no effort) then probes none, minimal, low, medium, high until one is accepted, and reports only "lowest ACCEPTED among the probed names". It claims nothing about A3's lowest-supported effort.

## Functional fixes after the 20-question pilot (2 Dec 2026)
Evidence: `eval/rag-dataset/PILOT_RESULTS.md` (20 questions, development project, real models). SPEC.md is not edited; these are implementation decisions inside SPEC v1.1's grounding rules, recorded here. All checks are offline (scripted models, real SOP text); none of them has been run against a real model since the change.

- **F1 Table evidence is completed from the source (`lib/rag/tables.ts`, called by `verifyStage1`).** A8/D2 require a table row to be quoted with its complete header row. Models usually quote the row alone, which was dropped (`d2:table_header_missing`) and cost correct claims, relationship sources and not-covered pointers (G15, G19). Now a fragment that is a COMPLETE data row of a table in the cited section gets that table's header row, copied verbatim from the stored section, inserted before it. The displayed quote is still verbatim source text and is still verified by `verifyQuote` afterwards. A PARTIAL row, text that is not in the section, a row from another section's table, and a repair that would exceed the four-fragment limit all still fail D2 exactly as before. This replaces the "table rows without a header are dropped" limitation.
- **F2 Relationship source salvage (`verifyStage1`).** A relationship needs two verified sources from two sections. If the model's own quote for one source fails but a claim of the SAME ask from the SAME section survived stage 1, that claim's verified quote stands in for the source (logged as `relationship_source ... salvaged_from_claim`). Nothing is invented; with no such claim the source and, if fewer than two remain, the relationship are dropped as before. Stage 2 still judges `type_ok` for every relationship.
- **F3 Conflict probe (`lib/rag/conflicts.ts`, `pipeline.ts`, `regenerate.ts`).** The model is told to report contradictions, but it can state one side and never mention the other (G14). After the first attempt the server looks for a verified claim that names an actor while ANOTHER retrieved section has a line naming a DIFFERENT actor for the same decision (at least 60% of the claim's content words shared). If found, the existing single regeneration is used (reason `possible_conflict`) with a feedback line that quotes the other section and asks the model to report a contradiction/ambiguity if the sections differ. The server never decides a side, never invents precedence and never creates a relationship itself: only a relationship that the model reports and stage 2 accepts is shown (with the fixed "escalate to the SOP owners (...)" recommendation). A regeneration triggered ONLY by a possible conflict replaces the first answer only if it reports more non-complementary relationships and settles at least as many asks. No extra call is made when no candidate exists.
- **F4 Relevance of corrections (`entailment.ts`, verifier prompt).** The verifier's `answers_ask` now explicitly includes a correction of a value the question asserts. Because that is a model judgement, a deterministic rule also keeps a claim that the verifier found SUPPORTED but `answers_ask = false` when it shares at least two content words with the ask and states, for the same unit (money, percent, hours, days, ...), a value different from the one in the question and never the asked value. Partial and unsupported claims are never rescued; the verifier's own flag stays in the log and the private reason records `[kept: states the documented value for a value the question asserts]`.
- **F5 Property scope, check D6 (`lib/rag/scope.ts`, `verifyStage1`).** The corpus's property names are learned from tables whose header cell is "Property" (names present in at least two sections; short forms such as "Oak Street" or "Bellview"; sibling groups such as "Riverside Duplex A and B"), cached with the D3 name masks. A claim is dropped (`d6:property_scope`) only when the question names at least one property, the claim's text or quote names at least one, and none is in common. A claim that names no property, names the asked property, or a question that names no property are unaffected (enumeration and comparison questions keep every property's rule).
- **F6 Prompt guidance (generation and verifier).** Generic rules (no SOP content): cross-check sections for the same decision and report relationships keeping a claim per side; correct a leading question with the documented value instead of treating the topic as missing; state each documented branch of a conditional answer as its own claim; include limits, amounts, approval rules and each needed table row for "may/approve/offer/charge" questions without adding facts no ask needs; use only rules for the property asked. These affect a real model and are NOT verifiable offline.

Not done (needs a live re-run, which has not been authorized): confirming that the real model now reports the G14 conflict after the probe, that ADV-005 and PAR-006 now answer, and that the completeness guidance fills the G03, CPX-013, NUM-006 and AMB-002 gaps. Dataset expectations were not changed; see FUNCTIONAL_COMPLETION_REPORT.md for the expectations that look over-specified.

## Second functional fix pass, after pilot V2 (2 Dec 2026)
Evidence: `eval/rag-dataset/PILOT_RESULTS_V2.md`. SPEC.md, golden cases and the evaluation dataset are not changed. All checks are offline (scripted models, real SOP text); none has been re-run against a real model.

- **F7 Property scope refined (replaces F5's matching rule; `lib/rag/scope.ts`).** The first D6 dropped correct claims (CPX-003, NUM-001). A property name now scopes a claim only when the claim is ABOUT that property: parenthetical mentions and exception mentions ("Oak Street only", "except ...", "other than ...") are ignored, only the SUBJECT of a quote counts (the first cell of a table row; the whole fragment otherwise), and a question that compares or enumerates properties ("compared with the other properties", "which properties ...", "versus", "differ") is not checked at all. A Bellview-only row for a Riverside Duplex A question is still dropped; the sibling property still counts as different.
- **F8 Numerical conflicts (`lib/rag/conflicts.ts`, `quantities.ts`, `verify.ts`).** Two sources are an unresolved numerical conflict only when ALL hold: same dimension (time, money, percent, mass, distance), no equal value after unit conversion ("24 hours" = "1 day"; "4 hours" differs from "3 days"), at least two shared non-unit content words (>= 40% of the shorter side's), no sequence cue ("then", "after", "before", "first", "once", "until", ...) in either, and neither names a property. (a) A relationship the model typed `complementary` over such sources is shown as an AMBIGUITY with the escalation recommendation (logged `retyped_complementary_to_ambiguity`); a relationship typed ambiguity/contradiction keeps its type; genuinely complementary pairs keep theirs. (b) Two verified claims of one ask with such a conflict and no relationship are a probe candidate: the single existing regeneration quotes both and asks the model to report an ambiguity if neither quote explains the difference. The server never picks a timeline, invents precedence or creates a relationship itself.
- **F9 Omission probe (`lib/rag/completeness.ts`).** A claim often quotes one sentence of a line, or one table row, and leaves out what the same source states beside it. A candidate is (continuation) another sentence of the same line that shares a content word with the claim and states a quantity or a limiting word (must, never, only, not allowed, may not, cannot, except, unless, required), or (complement) another row of the same table whose first cell equals the claim row's first cell except for a negation word; neither is proposed if the answer already quotes it. A candidate adds reason `possible_omission` to the existing single regeneration and a feedback line quoting it ("if the ask needs it, add a claim; otherwise ignore"). A probe-only regeneration replaces the first answer only if it settles at least as many asks and quotes what the probe pointed at (or reports more conflict relationships); otherwise the first answer stands. Across the real corpus a first-sentence claim would trigger a continuation candidate on about 24 of 82 multi-sentence prose lines (8% of 295 prose lines): the cost is extra regenerations (latency), never an unverified claim.
- **F10 Conflict presentation (`verify.ts`, `regenerate.ts`).** (a) A side of a reported conflict carries the restriction the same line states right after it ("... decides whether to cancel the booking. The VA never cancels on their own."): the sentence is appended verbatim to that side's quote, in line order, only if the quote still verifies and only for non-complementary relationships. (b) A claim that only restates a side (same ask and section, quote inside that side's quote) is not shown again as a standalone claim (logged `claim_superseded: restates_side_of_conflict`), so no side is presented as "the answer" before the conflict is revealed; claims with other quotes and claims of other asks stay. (c) An ask answered by a reported conflict is not counted as "lost all its claims".
- **F11 NUM-006 reviewed, no code change.** The approval rule ("VAs never deduct on their own") is in another section (SOP05#5.2) than the deduction row (SOP05#5.1); the omission probe works within one section by design, and forcing a cross-section neighbour into every answer would add unrelated detail. NUM-006 was not assessed live (V2: the request timed out), so no claim is made either way.
