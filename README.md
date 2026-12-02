# Harbor & Pine Ops Assistant

A secure internal SOP assistant for the fictional short-term-rental company Harbor & Pine Stays. Staff ask operational questions; the assistant answers **only** from ten Markdown SOPs
(`sops/`), cites the exact SOP and section for every claim, surfaces conflicts between SOPs instead of merging them, and abstains when the SOPs do not support an answer.
The normative specification is `SPEC.md` (v1.1); `docs/DECISIONS.md` records every implementation decision, measured result and deviation.

**The problem.** Operations staff answer guests from dozens of rules spread across SOPs that sometimes disagree. A chatbot that sounds confident but invents a fee, a time or an approver is worse than none.
This project treats grounding as the product: nothing is shown until it has been checked against the SOP text, and "not covered" and "the SOPs conflict" are first-class answers.

## Status (read this first)
| Area | State |
| --- | --- |
| Implementation against SPEC v1.1 | Complete and tested locally: ingestion, hybrid retrieval, grounded answers with deterministic verification, semantic entailment, one regeneration, follow-up query rewrite, cross-reference expansion, controlled tier 2, authentication, per-user history, admin area (upload, editor, versions, call log), rate limiting |
| Additions after the spec baseline | Property-aware retrieval and source display, guest reply drafts, "Needs sign-off" notices, a redesigned interface (all described below) |
| Offline verification | `npm test` (unit + UI): **80 files / 1,244 tests passing**, plus typecheck, lint and production build clean (latest run, after the additions above). The database/RLS suites were last run on 2 Dec 2026 (13 files: 88 passed, 1 skipped, 6 `todo`) and have **not** been re-run since the property-scoping work |
| Real-model results | Two **20-question development-project pilots** (2 Dec 2026) and a limited follow-up evaluation, Pilot 3 (3 Dec 2026), which was stopped at its first property-scoped case (B1) under the evaluation stop criteria (summary below). The strict property-scope and template-card hardening made afterwards has passed offline validation; **real-model validation is still pending** |
| Deployment | Production deployment from commit `aa068b8` (Vercel deployment `dpl_4GpUFQQFkcSZYQF4U54NW8vQa8qp`, branch `main`, state **READY**), which includes the browser-based voice input: https://harbor-and-pine-assessment.vercel.app/. Deployment protection (Vercel authentication) was enabled in the last configuration check, so external reviewers may meet a Vercel sign-in before the application's login page. No production application smoke test and no real-device voice test has been performed from this repository. Production demo accounts exist (see [Deployment and reviewer access](#deployment-and-reviewer-access)); no password is recorded in this repository. `docs/DEPLOYMENT_CHECKLIST.md` lists the steps |

## Key capabilities
- **SOP-grounded conversational assistant.** Per-user chat history, follow-up questions (a retrieval-only query rewrite), structured answers with `answered` / `partial` / `not_covered` status computed by the server.
- **Hybrid retrieval.** Vector search (pgvector, `text-embedding-3-small`) and an OR keyword arm fused with reciprocal rank fusion (k = 60) inside one SQL function, `hybrid_search`; a confidence gate abstains without calling a model; one level of cross-reference expansion; a controlled full-corpus "tier 2" for a total verification failure or a suspected retrieval miss. There is **no separate reranking model**: ordering is the RRF score.
- **Claim-level verification and citations.** The model must return strict structured claims; each is checked deterministically (D1 handle, D2 line-bounded verbatim quote with complete table rows and headers, D3 numbers, D4 authority actor, D5 structure, D6 property scope, plus a strict check that rejects any reference to another property) and then semantically by a verifier model (supported / partial / unsupported, and whether it answers the ask). Failed claims are dropped, never shown. Citations are chips linked to source cards (SOP title, section path, owner, last-reviewed date, verified quote, full section on demand, and an "updated since" notice when a section was superseded).
- **Conflicts are disclosed, not resolved.** Contradictions and ambiguities between sections are shown side by side with both quotes and an escalate-to-owners recommendation.
- **Property-aware retrieval and source display.** A property selector (the five properties the SOPs list) limits retrieval, claim checks and source cards to that property plus shared content. See [Property scoping](#property-scoping) for what it does and does not guarantee.
- **Guest reply drafts.** Under a verified answer, an optional editable draft built only from the verified claim texts (verbatim) between placeholder greeting and sign-off, with a copy action. A draft never carries another property's rule: a claim is kept only when it is demonstrably safe for the answer's stored property (or, for All properties, names no property and is not property-dependent), otherwise it is omitted unedited and staff are told to review the source. No draft is offered for not-covered or conflicting answers; partial or approval-gated answers carry explicit `[Not covered…]` / `[Needs approval from …]` placeholders.
- **Voice input (optional, browser-based).** A microphone button beside Send fills the question box using the browser's Web Speech API (Chrome, Edge and recent Safari; hidden with a notice elsewhere, for example Firefox). It shows interim text while listening, appends the final text after anything already typed, keeps the 2,000-character limit, and **never sends automatically**: the user reviews and presses Send. Listening stops on send, when a request is pending, on typing and on leaving the page; permission-denied, no-microphone, no-speech and network errors are announced in a status line. **Privacy limitation:** browser speech recognition may send audio to the browser vendor's speech service (for example Google for Chrome), so audio is not guaranteed to stay within this application, and staff should not dictate guest personal data. The application receives only the resulting text. It has been tested with a simulated recognizer only, not with real microphones or browsers.
- **"Needs sign-off" notices.** A restrained notice near the top of an answer, taken only from verified structured fields: *Approval required* (a verified authority claim and its actor), *Conflicting SOPs* (a contradiction, with the SOP owners) and *Escalation required* (an ambiguity). Ordinary informational answers never show it; nothing is inferred from answer wording.
- **SOP Library.** A read-only place to browse, search and read the active SOPs without asking the assistant: documents listed from stored metadata, search over titles, headings and text, the stored text with headings, lists and tables preserved, a property filter that follows the same applicability and source-filtering rules as source cards (sections for other properties hidden, rows for other properties removed line by line, unseparable sections withheld with an explanation), and "Ask about this SOP" / "Ask about this section" links that pre-fill the chat question (never sent automatically, so the normal retrieval, generation and verification pipeline answers it). Sidebar link and routes: `/library`, `/library/<doc>`.
- **Admin area.** Upload and edit SOPs with versioning and diff preview, version history and revert, and an LLM call log (admin only).

## Architecture
```mermaid
flowchart LR
  Q["Staff question<br/>+ property (optional)"] --> API["POST /api/chat<br/>auth, validate, rate limit,<br/>start_turn"]
  API --> RW["Rewrite<br/>(follow-ups only)"]
  RW --> EMB["Embed query"]
  EMB --> HS["hybrid_search<br/>vector + keyword, RRF"]
  HS --> F["Property filter<br/>(headings-based eligibility,<br/>adaptive candidate count)"]
  F --> G{"Confidence<br/>gate"}
  G -- low --> ABS["Abstain<br/>(no model call)"]
  G -- ok --> X["Cross-reference<br/>expansion"]
  X --> GEN["Answer generation<br/>(strict schema)"]
  GEN --> V1["Deterministic checks<br/>D1-D6"]
  V1 --> V2["Semantic entailment<br/>(verifier model)"]
  V2 --> RG["At most one<br/>regeneration"]
  RG --> T2["Tier 2 (full corpus)<br/>only on total failure"]
  T2 --> ST["Server status +<br/>finish_turn"]
  RG --> ST
  ST --> R["Response: verified answer,<br/>citations, source cards,<br/>sign-off, optional draft"]
```

### Request lifecycle
1. **Question and property.** The UI sends `{ question, session_id, property? }`. `property` is a canonical id validated server-side (an unknown value is a 400); the default is all properties and the request is then identical to the pre-scoping one.
2. **Auth and admission.** `requireUser` (server-confirmed `getUser`), zod validation and size limits, per-user and global rate limits, then `start_turn` records the user message.
3. **Retrieval.** Follow-ups are rewritten into a standalone query (retrieval only; displayed spans always come from the original question). The query is embedded and `hybrid_search` returns the fused candidates.
4. **Property filtering (when a property is selected).** Section applicability is computed from the corpus's own headings (no ids hard-coded). `hybrid_search` has no property filter, so the candidate lists are lengthened by the number of ineligible sections, ineligible sections are removed, and ranking, scores and the final limit of 12 are unchanged. Cross-reference expansion and tier 2 use the same eligibility, and the confidence gate sees only eligible rows.
5. **Generation.** One strict-structured-output call over the eligible sections (opaque handles). The model's schema and the server's verified-answer schema are separate; `unverified` is server-generated only.
6. **Verification.** Deterministic checks D1–D6 (D6 also reads three written value patterns per line so one property's value is not attributed to another), then semantic entailment, then at most one regeneration with feedback. The same eligible evidence map is used for every step, so an excluded section cannot re-enter.
7. **Response.** Status is computed by the server; the answer, citations and its stored `property_scope` are persisted with `finish_turn`. The UI renders only verified fields. Source cards request sections with the answer's stored property (never the current selector) and show full, filtered or disabled views.

Infrastructure failures (including any entailment failure) are error turns, never abstentions. Code layout: `lib/rag` (pipeline, verification, applicability), `lib/ingest`, `lib/chat`, `lib/admin`, `lib/eval` (evaluation harness), `lib/shared` (client-safe types, properties, guest reply and sign-off logic), `app` and `components` (UI and API routes), `supabase/migrations`, `tests`, `eval`, `scripts`.

## Technology and key decisions
Next.js 16 (App Router, `proxy.ts`), React 19, TypeScript, Tailwind CSS 4, zod; Supabase (Postgres, pgvector, Auth, Row Level Security); OpenAI (`text-embedding-3-small`, one chat model, one verifier-class model); vitest and Testing Library; one WebGL effect (React Bits Aurora, vendored under `components/react-bits/`, free MIT + Commons Clause, no extra dependency).
- **Verification before display.** Every shown fact is a verified claim, a verbatim quote or a fixed string; the model cannot emit `unverified`, source references or question wording.
- **Retrieval and generation in the application, search in SQL.** Fusion happens in one `SECURITY INVOKER` function so Row Level Security applies to search.
- **Writes only through functions.** Clients cannot insert; chat and ingestion writes go through `start_turn` / `finish_turn` / `apply_ingestion` (service role, ownership re-checked inside).
- **Server-side scoping, never the client or the model.** The model never decides which property's sections are relevant.
- **Deterministic first, model second.** Cheap exact checks run before any verifier call; the verifier cannot rescue a claim that failed a quote check.
- **Specification discipline.** SPEC v1.1 is frozen; deviations and measured results are recorded in `docs/DECISIONS.md`.

## Security
- **Database.** Row Level Security is on for every table. `anon` has no privilege on anything. `authenticated` can only `select` SOP data, profiles and its own chat data, `delete` its own sessions and `update` the title of its own sessions; it has no insert on any table. `audit_privileges()` reports any deviation and is part of `check-index`. Default privileges are revoked so no future object is exposed implicitly.
- **Verification-reasons privacy.** The verifier's free-text reasons are internal: stored only in `verification_reasons` (RLS on, no policy, service role only). `citations.verification` and `llm_calls.retrieval` hold only enums, booleans and counts, and every API response goes through an allowlist (`lib/chat/sanitize.ts`).
- **Application.** `requireUser` on every API route, `requireAdmin` on admin routes; no public sign-up; zod validation and size limits; the secret-key client is `server-only` and imported by a fixed set of modules (a test fails otherwise); safe Markdown rendering; fixed security headers; distributed rate limiting; prompt-injection defenses (tags neutralized, data-only payloads, strict schemas); a bundle scan checks client output for secret values and key shapes.
- **Property scoping is not an access boundary.** Any signed-in user can read every active SOP (that is what RLS allows); the property selector is a relevance and display control.
- **Test safety.** Database test projects refuse any target that is not the local stack or one explicitly configured development project, and never production.

## Property scoping
Full rules, counts and evidence: [`docs/PROPERTY_SCOPING.md`](docs/PROPERTY_SCOPING.md).
- **How applicability is established.** From headings only: 5 sections are property-specific, 1 is multi-property (Riverside Duplex A and B), 2 state they are global, and 91 are unstated. Of those 91, 72 name no property (treated as shared, not confirmed global) and 19 mention properties inside tables or clauses.
- **What is enforced.** Retrieval, expansion and tier 2 exclude ineligible sections; claim checks drop values that belong only to other properties (for the patterns in SOP10#5, SOP02#5.2, SOP02#2 and SOP02#4.1); source cards show unfiltered text only when nothing concerns other properties, filter whole rows or bullets (every kept line is byte-identical to the SOP), or disable the full-section view and keep the verified quote.
- **Property isolation is NOT complete.** The 19 mixed sections reach the model for every property. Implicit exclusions are not enforced (for example Bellview's building-provided internet versus the provider-outage rows in SOP04#4, or pet rules shown for pet-free properties). With a property selected, a strict stage-1 check rejects any claim, claim quotation, relationship source quotation, not-covered quotation or template card (title and body) that names another property, including inside an exception or parenthetical (a rejection triggers the single regeneration; nothing rejected is displayed or persisted). It rejects rather than trims, so a claim that can only be quoted together with another property's text is dropped, and this has not been measured with a real model. The generation and verifier prompts do not know the selected property. A question about a different property is answered from shared sections under the "Answering for" label. `/api/sources` without a property still returns full sections to any signed-in user.
- **Untested against real services.** Property scoping, the adjusted candidate counts and the scoped source calls have been tested only with scripted models, fakes and the real parsed corpus.

## Evaluation
**Offline (no real service).** Unit and UI tests run the real parser, chunker, verification code and SOP text with scripted models; the golden set and injection variants are validated against the real SOPs (`npm run validate-golden`); the A12 evaluation harness (`lib/eval`, `eval/run.ts`: fixed schedule, hash-chained ledger, hard budget stops, holdout rule) is tested offline. A 120-case evaluation dataset (`eval/rag-dataset/`, v1.2 freeze candidate) exists; **the full 120-case evaluation has not been run.**

**Real services, retrieval only (1 Dec 2026, development corpus, real `text-embedding-3-small` query embeddings).** 30 golden questions (22 non-holdout, 8 holdout), 10 SOPs / 99 sections. Full output: `eval/results/retrieval.md`.

| A6 gate (non-holdout) | Target | Measured |
| --- | --- | --- |
| Keyword (OR) recall@20 | >= 0.90 | 0.975 |
| Hybrid recall@12, answerable | >= 0.95 | 1.000 |
| Confidence gate fires on an answerable case | never | 0 of 17 |

Hybrid doc-precision@5 is 0.710 (reported, target 0.50). This measures retrieval only, on direct retrieval before cross-reference expansion existed, with 30 questions.

**Real models, end to end: two 20-question pilots (2 Dec 2026) and a limited follow-up (Pilot 3, 3 Dec 2026).** The real application ran locally against the **development** project (chat and verifier `gpt-5.4-mini`, verifier effort `none`, embeddings `text-embedding-3-small`), one run per case, judged by the same assistant that wrote the dataset: functional evidence, not statistically reliable rates. Reports: `eval/rag-dataset/PILOT_RESULTS.md` and `PILOT_RESULTS_V2.md`; fixes in `FUNCTIONAL_COMPLETION_REPORT.md`. The Pilot 3 report (`eval/rag-dataset/PILOT_RESULTS_V3.md`) is a local, uncommitted file.

| Measure | Pilot 1 | Pilot 2 (after five fixes) | Pilot 3, Phase A (same 20 cases) |
| --- | --- | --- | --- |
| PASS / PASS* / FAIL / not assessed | 8 / 7 / 5 / 0 | 11 / 5 / 3 / 1 | 8 / 8 / 4 / 0 |
| Strict pass (PASS only) | 8/20 | 11/20 | 8/20 |
| Unsupported questions correctly abstained | 3/3 | 3/3 | 3/3 |
| False abstentions | 1 | 0 | 0 |
| Invented facts found | 0 | 0 | 0 |
| Conflict disclosure (G14, G15) | 0/2 | 1/2 | 0/2 |
| Latency, mean / p95 (successful requests) | 11.8 s / 25.8 s | 14.4 s / 24.1 s | see the Pilot 3 report |

One Pilot 2 request timed out with no response (NUM-006) and was not assessed. **Pilot 3 (3 Dec 2026)** was a limited follow-up: it re-ran the same 20 cases (Phase A, results in the table above) and began the pre-registered property-scoped Phase B. Phase B was **stopped at its first case, B1**, under the project's stop criteria, because a fact belonging to another property appeared in the final answer to a question scoped to a single property; the other seven Phase B cases were **not run**, and no further pilot cases have been run since. Pilot 3 was a limited follow-up and did not complete the planned evaluation. The remaining property-scoped cases were not run. Subsequent hardening has passed offline validation; real-model validation remains pending. The strict property-scope rule and the template-card check (see Property scoping) were added afterwards. Pass* means every ask was answered correctly and grounded but a dataset-required fact or citation was missing. Further fixes were made after Pilot 2 and are covered by offline tests only. **Not measured with a real model:** the strict property-scope and template-card hardening, a passing property-scoped answer, guest drafts, sign-off notices, cross-reference expansion and tier 2, and holdout cases.

Model smoke checks (`npm run model-smoke`, `npm run verifier-smoke`, 2 requests each) confirmed the chosen model accepts the request shape (temperature 0, strict schema, reasoning effort `none`); the chat model choice is **provisional**.

## Known limitations
- Property isolation is partial (see above). Pilot 3 stopped at B1 when another property's fact appeared in a property-scoped answer; the hardening added afterwards is verified offline only, and real-model behavior for scoped answers is unknown.
- Real-service behavior of the latest changes (property-scoped sources, adaptive candidate counts) has not been exercised; migrations for production were never confirmed.
- Conflict disclosure and completeness depend on the model; conflicts are reported when the model reports them and the verifier accepts them (G15 was still missed in Pilot 2). Probes that ask the model to look again only offer; the model decides.
- Guest reply drafts use the verifier-approved claim wording written for staff, so they can read stiffly and must be reviewed before sending; "needs sign-off" covers only structured approval, conflict and ambiguity signals, not escalations stated inside ordinary procedure sentences.
- Voice input depends on the browser's speech recognition (unavailable in Firefox; may use a vendor cloud service) and has not been tried on real devices; no streaming (the UI shows timer-driven progress); English-only full-text search; 30 golden questions; duplicate-turn protection is application-level and can race across tabs; sign-up is disabled (seeded accounts only).
- The Access Sheet, contact sheet and other external resources named in the SOPs are absent by design and are never invented.
- Latency is 10 to 30 seconds per answer in the pilots (several model calls per question).

## Setup
(Throughout the docs, `hp-dev` and `hp-prod` name the development and production Supabase projects used while building this; the local Docker stack is separate.)

1. `npm install` (Node 20.9 or newer).
2. Create a Supabase project. Settings > API Keys: a publishable key and a secret key.
3. Apply **all five migrations, in this order** (Supabase SQL editor or `supabase db push`): `20261201000001_security_defaults.sql`, `20261201000002_schema.sql`, `20261201000003_functions.sql`, `20261201000004_grants_rls.sql`, `20261202000001_verification_reasons.sql` (all under `supabase/migrations/`). Then `select * from public.audit_privileges();` must return no rows.
4. Auth settings: disable sign-ups and email confirmation; set the Site URL to the app URL (there is no OAuth or email callback route).
5. Copy `.env.example` to `.env.local` and fill it in (git-ignored; never commit values). Scripts load `.env.local` (or `--env-path=<file>`); values are never printed. `.env.example` is refused as a source.
6. `npm run seed-users` creates the admin, demo-a and demo-b accounts (and an eval account outside production) from `SEED_*_EMAIL`. Passwords are generated, written to a private mode-600 file outside the repository, and never printed. Re-running keeps existing passwords; `--rotate` is a deliberate credential reset for the operator, not a way to retrieve or share credentials.
7. `npm run ingest` ingests `sops/` (needs `OPENAI_API_KEY` for embeddings) and then runs `check-index`. Run it twice: the second run reports ten unchanged documents.
8. `npm run dev`.

### Environment variables (names only; see `.env.example`)
- Supabase: `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`, `SUPABASE_SECRET_KEY` (server only)
- OpenAI: `OPENAI_API_KEY`, `OPENAI_CHAT_MODEL`, `OPENAI_CHAT_TEMPERATURE`, `OPENAI_VERIFIER_MODEL`, `OPENAI_VERIFIER_REASONING_EFFORT`, `OPENAI_EMBEDDING_MODEL`. The chat API returns 503 without a configured verifier model and effort
- Runtime: `APP_ENV` (development, eval or production), `CRON_SECRET`, `APP_URL`, `RETRIEVAL_MIN_SIM`, `RETRIEVAL_ABSTAIN_MAX_LEXCOV`, `TIER2_BAND_MAX_SIM`, `TIER2_MAX_TOKENS`, `RATE_LIMIT_*`
- Local tooling and tests only (never in a hosting environment): `OPENAI_BASE_URL`, `PROD_SUPABASE_URL`, `PROD_PROJECT_REF`, `HP_DEV_PROJECT_REF`, `DEMO_A_*`, `DEMO_B_*`, `SEED_*`, `EVAL_*` (account, budget caps, prices), `PG*`, `TEST_*`

## Scripts and tests
| Command | Purpose | Needs a service? |
| --- | --- | --- |
| `npm run dev` / `build` / `start` | Run, build, serve | Supabase + OpenAI at runtime |
| `npm test` | Unit and UI tests (vitest) | No |
| `npm run typecheck` / `npm run lint` | `tsc --noEmit` / ESLint | No |
| `npm run validate-golden` | Golden set and injection variants against the real SOPs | No |
| `npm run scan-bundle` | After a build: client output must hold no secret values or key shapes (the SDK's own `sb_secret_` literal is informational) | No |
| `npm run test:db:local` | RLS, fixture and ingestion suites on the isolated Docker stack (`scripts/local-stack.sh`) | Local Docker only |
| `npm run test:rls` | Fixture-independent RLS suite (local stack or the configured dev project) | Dev project optional |
| `npm run ingest`, `check-index`, `seed-users` | Ingestion, index and privilege audit, account seeding | Supabase (+ OpenAI for ingest) |
| `npm run retrieval-eval` | A6 retrieval evaluation (`-- --fake-embeddings` is a plumbing run only) | OpenAI + Supabase |
| `npm run model-smoke`, `verifier-smoke`, `golden-smoke` | Real-API smoke tools (a few requests each) | OpenAI / a deployed target |
| `npm run eval`, `eval-sweep`, `eval-lifecycle`, `eval-rewrite-smoke` | Evaluation harness with a fixed schedule, ledger and hard stops | Real models for `eval` |

Database test safety: projects that create fixtures refuse every remote target; remote-safe tests refuse production and anything not positively identified. Local browser verification without credentials: start the local stack, run `node scripts/dev-e2e/server.mjs` (mock auth gateway and scripted fake OpenAI), build against the loopback URLs and sign in with the fake credentials defined there; this does not verify Supabase or OpenAI.

## API
All routes require a signed-in user (`requireUser`); otherwise `401 {"error":"unauthorized"}`. Errors are `{ "error": "<code>", "message": "<fixed text>" }` with no stack traces, provider text, prompts or secrets; responses are `Cache-Control: no-store`.

`POST /api/chat` (`maxDuration = 120`, 90 s pipeline deadline). Body `{ "question": string (1-2000 chars), "session_id"?: uuid | null, "property"?: "harbor-loft" | "oak-street-cottage" | "bellview-tower-1207" | "riverside-duplex-a" | "riverside-duplex-b" | "all" }`, `Content-Type: application/json`, at most 16 KB, unknown keys rejected.
- 200 `{ session_id, user_message_id, message: { id, role: "assistant", status, content, answer, citations[] } }`. `answer` is the verified structured answer (client-safe fields; `property_scope` is present only for a scoped answer), `citations[]` are `{ section_id, section_key, kind, quote_fragments, ordinal }`. No verification record or verifier reason is returned.
- 400 `invalid_json` / `invalid_request`, 413, 415; 404 `session_not_found` (also another user's session); 409 `turn_in_progress`; 429 `rate_limited` + `Retry-After`; 502 `upstream_error` and 504 `timeout` (an error message was persisted); 500 `internal_error`; 503 `service_unavailable`.

`GET /api/sessions`, `GET|PATCH|DELETE /api/sessions/{id}` (own sessions only; a malformed, missing or another user's id is `404`).
`GET /api/sops[?q=<text>][&property=<id>]` returns the SOP Library: the active documents with stored metadata (`doc_key`, `title`, `owner`, `last_reviewed`, `version`, `applies_to`, `section_count`) and, with `q` (at most 100 characters), the matches in titles, headings and the text that may be shown for the selected property, as verbatim excerpts. `GET /api/sops/{docKey}[?property=<id>]` returns one SOP's stored sections in order (`heading`, `badge`, and `mode`: `full`, `filtered` with `hidden_rows`, or `disabled` with no text). Both are read-only (GET only), require a signed-in user, run under RLS and return a fixed message on errors. Like `/api/sources`, they are a display filter, not access control.
`GET /api/sources?ids=<uuid>,...[&property=<id>]` (at most 50) returns the source-card data (document metadata, heading path, section text, templates, currency, and, with `property`, a `scope` object: `full`, `filtered` or `disabled`). Read-only and user-scoped (RLS).

## Screenshots
Captured from the running application (`next build` + `next start`, signed in with an existing development test account), at 1440×900 (desktop) and 390×844 (mobile). The account address is masked in the images. Nothing was sent to a model for these captures: the conversations shown are **stored answers produced by the 2 Dec 2026 real-model development pilots**, re-opened read-only. They were generated before property scoping, guest drafts and sign-off notices existed, so they carry no stored property (scope "All properties"); the guest reply draft and the "Needs sign-off" notice are computed in the browser from the stored verified answer. Files are in [`docs/screenshots/`](docs/screenshots/).

| View | Desktop | Mobile |
| --- | --- | --- |
| **Sign-in** | ![Sign-in, desktop](docs/screenshots/01-login-desktop.png) | ![Sign-in, mobile](docs/screenshots/01-login-mobile.png) |
| **Welcome / empty state** (rainforest atmosphere, suggested questions, floating composer) | ![Empty state, desktop](docs/screenshots/02-empty-state-desktop.png) | ![Empty state, mobile](docs/screenshots/02-empty-state-mobile.png) |
| **Property selector** (Oak Street Cottage selected; the composer shows "Answering for") | ![Property selector, desktop](docs/screenshots/03-property-selector-desktop.png) | ![Property selector, mobile](docs/screenshots/03-property-selector-mobile.png) |
| **Grounded answer with citations and source cards** | ![Answer with citations, desktop](docs/screenshots/05-answer-citations-sources-desktop.png) | ![Answer with citations, mobile](docs/screenshots/05-answer-citations-sources-mobile.png) |
| **Expanded source section** (unfiltered: this stored answer predates property scoping) | ![Expanded source, desktop](docs/screenshots/06-source-section-expanded-desktop.png) | ![Expanded source, mobile](docs/screenshots/06-source-section-expanded-mobile.png) |
| **Optional guest reply draft** | ![Guest reply draft, desktop](docs/screenshots/07-guest-reply-draft-desktop.png) | ![Guest reply draft, mobile](docs/screenshots/07-guest-reply-draft-mobile.png) |
| **"Needs sign-off"** (conflict and approval) above the conflict block | ![Needs sign-off, desktop](docs/screenshots/08-needs-signoff-conflict-desktop.png) | ![Needs sign-off, mobile](docs/screenshots/08-needs-signoff-conflict-mobile.png) |
| **Conversation drawer** (mobile) | | ![Conversation drawer, mobile](docs/screenshots/04-conversations-drawer-mobile.png) |

Partial answer with explicit placeholders in the draft (`[Needs approval from …]`, `[Not covered by the SOPs: …]`): ![Partial draft, desktop](docs/screenshots/07b-guest-reply-draft-partial-desktop.png)

**Not shown:** a source section filtered for a selected property. That view appears only for an answer generated under a selected property (the property is stored with the answer), and producing one needs a new model-backed answer, which was not run for these captures. It is covered by tests (`tests/ui/source-scope.test.tsx`, `tests/unit/property-hardening.test.ts`).
The older images in `docs/ui-walkthrough/` predate the current interface. The guest-reply captures were taken before the property-safety rule for drafts: the "only one car per booking" draft comes from a Bellview-specific section and would now be withheld for an All-properties answer.

## Deployment and reviewer access

**Production URL:** https://harbor-and-pine-assessment.vercel.app/

- **Deployment status.** The production deployment from commit `aa068b8` (Vercel deployment `dpl_4GpUFQQFkcSZYQF4U54NW8vQa8qp`, environment production, branch `main`) is **READY** and includes the browser-based voice input. No production application smoke test, golden-smoke run or real-device voice test has been performed from this repository; voice input has been tested only with a simulated recognizer. See `docs/DEPLOYMENT_CHECKLIST.md` for deployment details and `docs/DEMO_SCRIPT.md` for a three-minute local demonstration using scripted services.
- **Deployment protection.** In the last configuration check, Vercel deployment protection was **enabled** (`ssoProtection.enabled = true`, `deploymentType = all_except_custom_domains`) and no custom domain was configured. External reviewers may therefore encounter a Vercel authentication screen before reaching the application's login page. Being deployed and live does not mean the site is publicly accessible without authentication, and it should not be assumed to be. The setting has not been changed.
- **Production demo accounts.** Accounts were created in the production Supabase project with `npm run seed-users` (admin, demo-a, demo-b; no eval account). The three addresses are `shoaib@example.com`, `demo@example.com` and `demo2@example.com`; **which is the admin and which are demo-a and demo-b is inferred from the seeding order, not confirmed.** Whether production ingestion has been run is **not confirmed here**. Passwords are generated, kept in a private mode-600 file outside this repository, and are **never stored in the repository or this README**; they are shared privately by the operator.
