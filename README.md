# Harbor & Pine Ops Assistant

A secure internal SOP assistant for the fictional short-term-rental company Harbor & Pine Stays. Staff ask operational questions; the assistant answers **only** from ten Markdown SOPs
(`sops/`), cites the exact SOP and section for every claim, surfaces conflicts between SOPs instead of merging them, and abstains when the SOPs do not support an answer.
The normative specification is `SPEC.md` (v1.1); `docs/DECISIONS.md` records every implementation decision, measured result and deviation.

## Status (read this first)
| Area | State |
| --- | --- |
| Implementation against SPEC v1.1 | Complete and tested locally: ingestion, retrieval, grounded answers with deterministic verification, semantic entailment, one regeneration, follow-up query rewrite, cross-reference expansion, controlled tier 2, authentication, per-user history, admin area (upload, editor, versions, call log), rate limiting |
| Local verification | `npm test` 61 files / 969 tests; local database and RLS suites 13 files / 88 passed, 1 skipped, 6 `todo`; typecheck, lint, production build, `validate-golden` and a bundle scan with synthetic canaries all clean (2 Dec 2026) |
| Real-model evaluation | **Not run.** The harness, schedule, budget hard stops and holdout ledger exist and are tested offline; no answer-quality, citation-correctness or abstention metric has been measured against a real model. The only real-service result is the retrieval evaluation below (real embeddings, retrieval only) |
| Deployment | **Not deployed yet.** There is no live URL and no demo credentials in this repository. `docs/DEPLOYMENT_CHECKLIST.md` lists the steps |

## Architecture
Next.js 16 (App Router, `proxy.ts`), TypeScript, Tailwind; Supabase (Postgres, pgvector, Auth, Row Level Security); OpenAI (`text-embedding-3-small`, one chat model, one verifier-class model).
Request flow for `POST /api/chat`: authenticate, validate, rate limit, `start_turn` -> rewrite (follow-ups only) -> embed -> hybrid search (vector + OR keyword arm, reciprocal rank fusion k = 60)
-> confidence gate (low confidence abstains and calls no model) -> cross-reference expansion -> answer (strict structured output) -> deterministic checks D1 to D5 (handle, line-bounded quote,
numbers, authority actor, structure) -> semantic entailment by the verifier model -> at most one regeneration -> controlled tier 2 over the full corpus (only for a total verification failure
or a suspected retrieval miss) -> server-computed status -> `finish_turn`. Nothing is shown before it is verified; every displayed fact is a verified claim, a verbatim quote or a fixed string.
Infrastructure failures (including any entailment failure) are error turns, never abstentions. Code layout: `lib/rag` (pipeline), `lib/ingest`, `lib/chat`, `lib/admin`, `lib/eval` (evaluation harness), `app` and `components` (UI and API), `supabase/migrations`, `tests`, `eval`, `scripts`.

## Setup
(Throughout the docs, `hp-dev` and `hp-prod` name the development and production Supabase projects used while building this; the local Docker stack is separate.)

1. `npm install` (Node 20.9 or newer).
2. Create a Supabase project. Settings > API Keys: a publishable key and a secret key.
3. Apply **all five migrations, in this order** (Supabase SQL editor or `supabase db push`):
   1. `supabase/migrations/20261201000001_security_defaults.sql`: extension schema, default-privilege revocations
   2. `supabase/migrations/20261201000002_schema.sql`: tables, constraints, indexes
   3. `supabase/migrations/20261201000003_functions.sql`: `is_admin`, `handle_new_user`, `hybrid_search`, `apply_ingestion`, `start_turn`, `finish_turn`, `rate_limit_hit`, `audit_privileges`
   4. `supabase/migrations/20261201000004_grants_rls.sql`: grants and Row Level Security policies
   5. `supabase/migrations/20261202000001_verification_reasons.sql`: the private, server-only `verification_reasons` table; updates `finish_turn` and `audit_privileges`

   Then `select * from public.audit_privileges();` must return no rows.
4. Auth settings: disable sign-ups and email confirmation; set the Site URL to the app URL (there is no OAuth or email callback route).
5. Copy `.env.example` to `.env.local` and fill it in (git-ignored; never commit values). Scripts load `.env.local` (or `--env-path=<file>`); values are never printed. `.env.example` is refused as a source.
6. `npm run seed-users` creates the admin, demo-a and demo-b accounts (and an eval account outside production) from `SEED_*_EMAIL`. Passwords are generated, written to a private mode-600 file outside the repository, and never printed; `--rotate` issues new ones.
7. `npm run ingest` ingests `sops/` (needs `OPENAI_API_KEY` for embeddings) and then runs `check-index`. Run it twice: the second run reports ten unchanged documents.
8. `npm run dev`.

### Environment variables (names only; see `.env.example`)
- Supabase: `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`, `SUPABASE_SECRET_KEY` (server only)
- OpenAI: `OPENAI_API_KEY`, `OPENAI_CHAT_MODEL`, `OPENAI_CHAT_TEMPERATURE`, `OPENAI_VERIFIER_MODEL`, `OPENAI_VERIFIER_REASONING_EFFORT`, `OPENAI_EMBEDDING_MODEL`. The chat API returns 503 without a configured verifier model and effort
- Runtime: `APP_ENV` (development, eval or production), `CRON_SECRET`, `APP_URL`, `RETRIEVAL_MIN_SIM`, `RETRIEVAL_ABSTAIN_MAX_LEXCOV`, `TIER2_BAND_MAX_SIM`, `TIER2_MAX_TOKENS`, `RATE_LIMIT_*`
- Local tooling and tests only (never in a hosting environment): `OPENAI_BASE_URL`, `PROD_SUPABASE_URL`, `PROD_PROJECT_REF`, `HP_DEV_PROJECT_REF`, `DEMO_A_*`, `DEMO_B_*`, `SEED_*`, `EVAL_*` (account, budget caps, prices), `PG*`, `TEST_*`

## Security
- **Database.** Row Level Security is on for every table. `anon` has no privilege on anything. `authenticated` can only `select` SOP data, profiles and its own chat data, `delete` its own sessions and `update` the title of its own sessions; it has no insert on any table. Chat writes go only through `start_turn` / `finish_turn` (service role, ownership re-checked inside), ingestion only through `apply_ingestion`, rate limiting through `rate_limit_hit`. `audit_privileges()` reports any deviation and is part of `check-index`. Default privileges are revoked so no future object is exposed implicitly.
- **Verification-reasons privacy.** The verifier's free-text reasons are internal. They are stored only in `verification_reasons`: RLS on, no policy, no privilege for `anon` or `authenticated`, service role only (tests prove direct PostgREST access is denied for the owner, other users and anonymous). `citations.verification` and `llm_calls.retrieval` hold only enums, booleans and counts, and every API response goes through an allowlist (`lib/chat/sanitize.ts`).
- **Application.** `requireUser` (server-confirmed `getUser`) on every API route, `requireAdmin` on admin routes; no public sign-up; zod validation and size limits; the secret-key client is `server-only` and imported only by a fixed set of modules (a test fails otherwise); safe Markdown rendering; fixed security headers; distributed rate limiting (per user per minute and hour, global per hour, admin commits); prompt-injection defenses (tags neutralized, data-only payloads, strict schemas); the bundle scan checks client output for configured secret values and key shapes.
- **Test safety.** Database test projects refuse any target that is not the local stack or one explicitly configured development project, and never production; fixtures never go to production.

## Tests
`npm test` (unit and UI), `npm run typecheck`, `npm run lint`, `npm run build`, `npm run validate-golden` (golden set and injection variants against the real SOPs), `npm run scan-bundle` after a build.
Verified locally on 2 Dec 2026: 61 files / 969 tests; local database suites (`npm run test:db:local` against the isolated Docker stack in `scripts/local-stack.sh`) 13 files / 88 passed, 1 skipped, 6 `todo`; `scan-bundle` clean in weak mode (key shapes) and in full mode with four synthetic canary values, with a planted canary detected.
The details below describe how the database tests are split.

- `npm test`: unit tests (chunker snapshots on the real SOPs, import guard).
- **Database security tests are split by whether they create fixtures** (the split is enforced, not just documented):
  - `npm run test:rls` (`tests/rls/`): **fixture-independent**. Safe against hp-dev and the local stack. It creates no SOP documents, sections, citations, ingestion runs or fixtures: its
    service-role client is wrapped (`tests/rls/ledger.ts`) and throws on any such write, on `apply_ingestion` and on `finish_turn` with citations. Its only side effect is one chat session per
    test user titled `RLS-PROBE-<id>` (plus a throwaway one), deleted in `afterAll` (cascade removes messages and llm_calls). Properties that need a fixture appear as explicit `it.todo`
    entries (reported as TODO, never as a pass).
  - `npm run test:rls:local` (`tests/rls-local/`) and `npm run test:integration`: **fixture-dependent** (reserved SOP97/SOP98, superseded versions, forged citations, ingestion). **Local stack only**:
    `tests/guard/local-only.ts` refuses every remote target, hp-dev included. `npm run test:db:local` runs all three.
  - Remote run needs NEXT_PUBLIC_SUPABASE_URL, the publishable and secret keys, DEMO_A_EMAIL/PASSWORD, DEMO_B_EMAIL/PASSWORD, `HP_DEV_PROJECT_REF` and `PROD_SUPABASE_URL`. The suite uses the publishable key and
    real signed-in users; the secret key only starts and finishes chat turns and cleans up. Export the demo credentials from the private credentials file into the process environment (never on a command line).
  - **Production guard (no override exists):** every database test project refuses to start unless the target is positively identified as the local stack (loopback URL and TEST_JWT_SECRET) or exactly
    `https://<HP_DEV_PROJECT_REF>.supabase.co` with PROD_SUPABASE_URL configured and different. It refuses a production URL or reference, APP_ENV=production, missing or conflicting configuration, and demo
    credentials not issued by the hp-dev project. Fixtures can never be fully removed (superseded versions are kept), so running fixture tests against hp-prod would permanently break `check-index` there.
- After `next build`: `npm run scan-bundle` (fails on configured secret values or key-shaped strings in client output;
  the Supabase SDK's own `sb_secret_` prefix literal is reported as informational only).
- `npm run retrieval-eval`: A6 retrieval validation (real embeddings, needs OPENAI_API_KEY; writes eval/results/retrieval.md).
  `-- --fake-embeddings` is a local plumbing run: only keyword-arm numbers are meaningful.

### Retrieval evaluation (real embeddings, 1 Dec 2026)
`npm run retrieval-eval` ran the 30 golden questions (22 non-holdout, 8 holdout) against the real development corpus (10 SOPs, 99 sections) with real
`text-embedding-3-small` query embeddings. Full results: `eval/results/retrieval.md` and `.json`. All three A6 gates passed (non-holdout):

| A6 gate | Target | Measured |
| --- | --- | --- |
| Keyword (OR) recall@20 | >= 0.90 | 0.975 (AND form, for the record: 0.292) |
| Hybrid recall@12, answerable | >= 0.95 | 1.000 |
| Confidence gate fires on an answerable case | never | 0 of 17 (0 of 23 including holdout) |

Hybrid doc-precision@5 is 0.710 (target 0.50, reported). In a separate read-only diagnostic run (scratch output, not committed), recall@12 was 1.000 for hybrid against 0.983 vector-only and
0.975 keyword-only (non-holdout), and hybrid MRR was 0.950. The gate at the default thresholds stopped one of the seven abstention cases (G28); the
rest pass the gate and depend on the model.

What this does **not** show: it measures retrieval only. It does not establish answer correctness, citation correctness or end-to-end abstention
reliability (generation and verification have not been evaluated against real models). The numbers above were measured on direct retrieval, before
cross-reference expansion (A6 step 5, now implemented) existed; expansion and tier 2 have no real-embedding evaluation yet.
Thirty questions is a small sample and some expected sections sit close to the top-12 cut-off, so treat these numbers as a check that retrieval
works on this corpus, not as a guarantee of production performance.

## Evaluation
SPEC A12 evaluation is implemented as a harness with a fixed, approved schedule and hard stops (`lib/eval`, `eval/run.ts`, `docs/DECISIONS.md` "Evaluation tooling"): baseline 66 question-runs (3 x the 22 non-holdout cases), iteration at most 66, an offline threshold sweep, a final evaluation of 90 (the only phase that includes the 8 holdout cases, run once), and 12 injection-variant runs; at most 234 question-runs, 702 model calls and 8 model calls per question-run, 236 embedding requests, plus operator-supplied token and spend caps. An append-only, hash-chained ledger enforces the quotas and the holdout rule; an offline preflight validates every setting before any network use. **None of this has been run against a real model**, so there are no answer-quality results to report.

## Chat and verifier model (provisional)
Configuration chosen for delivery: `OPENAI_CHAT_MODEL=gpt-5.4-mini`, `OPENAI_VERIFIER_MODEL=gpt-5.4-mini`, `OPENAI_VERIFIER_REASONING_EFFORT=none`; the chat temperature stays at its default of 0 (`OPENAI_CHAT_TEMPERATURE` unset). This choice is provisional and real-model answer quality has **not** been established.
- **Verifier smoke** (`npm run verifier-smoke`, 2 requests): `gpt-5.4-mini` accepted Chat Completions, temperature 0, strict JSON schema output and reasoning effort `none`, and returned the expected verdicts for the two-claim probe.
- **Chat smoke** (`npm run model-smoke -- --model=gpt-5.4-mini --max-calls=2`, 2 requests): the model accepted Chat Completions, temperature 0 and the strict schema, and both responses parsed and finished without truncation. The first case ("normal") failed deterministic verification: its table-row claim lacked the table's header row (`d2:table_header_missing`), the claim was dropped and the status was `not_covered`. The second case ("partial") correctly identified that the SOPs give no nightly rate, but the model also produced an unsupported absence claim that passed the deterministic checks; the semantic entailment step, which should drop such a claim, is not exercised by this smoke.
- **What this does not show:** the production pipeline would regenerate once (with feedback) when an ask loses all its claims, and would run entailment on every attempt. Both paths are covered by scripted tests, but neither has been validated against a real model, and no real-model evaluation has been run (see Evaluation above). The rate of table-header failures and the verifier's accuracy on SOP content are unmeasured.

## Deployment
Not deployed yet. `docs/DEPLOYMENT_CHECKLIST.md` lists the steps (Supabase production project, migrations, ingestion, account seeding, Vercel environment variables, live-URL verification) and `docs/DEMO_SCRIPT.md` a three-minute demo that runs locally with scripted services.

## Known limitations
After the 20-question pilot (see `FUNCTIONAL_COMPLETION_REPORT.md`) the pipeline completes a complete table row's header from the source, keeps a conflict relationship when the claims behind it verified, probes once for a competing section that names a different actor, accepts a supported correction of a value the question asserts, and drops a claim about a different property than the one asked. These fixes are covered by offline scripted tests only; they have not been re-run against the real models.

No streaming (the UI shows timer-driven progress steps); English-only full-text search; small evaluation sample (30 golden questions); LLM variance; the Access Sheet, contact sheet and other external resources named in the SOPs are absent by design and are never invented; duplicate-turn protection is application-level and can race across tabs; semantic entailment and conflict classification depend on the verifier model and are unproven against a real one; sign-up is disabled (seeded accounts only).

## API (M1 task 8)
All routes require a signed-in user (`requireUser`, server-confirmed `getUser`); otherwise `401 {"error":"unauthorized"}`.
Errors are `{ "error": "<code>", "message": "<fixed text>" }` and never contain stack traces, provider text, prompts, raw model
output or secrets. Responses are `Cache-Control: no-store`.

`POST /api/chat` (`maxDuration = 120`, 90 s pipeline deadline). Body `{ "question": string (1-2000 chars), "session_id"?: uuid | null }`,
`Content-Type: application/json`, at most 16 KB, unknown keys rejected.
- 200 `{ session_id, user_message_id, message: { id, role: "assistant", status: "answered" | "partial" | "not_covered", content, answer, citations[] } }`.
  `answer` is the verified structured answer (client-safe fields only), `citations[]` are `{ section_id, section_key, kind, quote_fragments, ordinal }`. No verification record or verifier reason is ever returned.
- 400 `invalid_json` / `invalid_request` (field paths only), 413 `payload_too_large`, 415 `unsupported_media_type`.
- 404 `session_not_found` (also for another user's session), 409 `turn_in_progress`, 429 `rate_limited` + `Retry-After`.
- 502 `upstream_error` and 504 `timeout`: an `error`-status assistant message was persisted; body carries `session_id`,
  `user_message_id`, `assistant_message_id`. 500 `internal_error` (persistence), 503 `service_unavailable` (configuration or limiter down).

`GET /api/sessions` -> `{ sessions: [{ id, title, created_at, updated_at }] }` (newest first, at most 100).
`GET /api/sessions/{id}` -> `{ session: { ..., messages: [{ id, role, content, status, answer, created_at, citations[] }] } }`.
`PATCH /api/sessions/{id}` body `{ "title": string (1-120) }` -> `{ session }`. `DELETE /api/sessions/{id}` -> 204 (messages and citations cascade).
A malformed id, a missing session and another user's session are all `404 session_not_found`.

`GET /api/sources?ids=<uuid>,...` (at most 50) -> `{ sources: [{ id, section_key, part, heading_path, content_md, is_active, doc: { doc_key, title, owner, last_reviewed, version, status }, templates[], currency: { state: "current" | "updated" | "removed", current_section_id } }] }`.
Read-only, user-scoped (RLS): ids the caller cannot see are simply absent. It exists because the source cards need SOP title, owner, review date, full text and
superseded state, which the answer payload does not carry.

## UI (M1 task 10)
`app/page.tsx` renders `components/ChatApp.tsx`; `/login` uses the existing Supabase password auth. The UI renders the structured `answer` and `citations`
fields, never `messages.content`. Every shown string is a verified claim, a verified actor, a verbatim quote fragment, a verbatim span of the employee's question,
a source-derived template card or a fixed string (`lib/shared/strings.ts`, shared with the server). Infrastructure errors are red alerts with retry; abstentions are
amber panels inside an answer; the two are never confused. One turn at a time per tab (the composer is disabled while pending). That is a UX guard only: two tabs or
clients can still race on the server (see DECISIONS.md). Screenshots: `docs/ui-walkthrough/`.

Local browser verification (no Supabase or OpenAI credentials needed; NOT a verification of those services): start the local stack (`scripts/local-stack.sh up`), then
`node scripts/dev-e2e/server.mjs` (mock Supabase Auth + REST gateway on :54500, scripted fake OpenAI on :54501), build with `NEXT_PUBLIC_SUPABASE_URL=http://127.0.0.1:54500`,
`OPENAI_BASE_URL=http://127.0.0.1:54501/v1` and the local fake keys, and sign in with the local fake credentials defined in `scripts/dev-e2e/server.mjs`. The fake chat model is scripted per question;
the real verifier still checks every quote, number and handle.

## Smoke tools (real-API tools; none has been run against a hosted project)
- `npm run model-smoke -- --model=<name>`: real-API smoke test of a candidate chat model through the exact production request path (chat completions, strict
  `json_schema`, `max_completion_tokens`, temperature 0) with five cases from the real SOPs: normal, partial, abstention (twice) and conflict. It checks whether
  `temperature: 0` is accepted and, only if the API rejects it with HTTP 400, retries the same request without it. It needs OPENAI_API_KEY, touches no database and changes
  no configuration; the model name is an argument, never a default. `--local-fake` (with OPENAI_BASE_URL on loopback) only validates the harness.
- `npm run golden-smoke -- --target=https://<app-url>`: read-only check of G01, G02, G03, G19 and G20 through the actual authenticated chat API. Needs the target project's
  NEXT_PUBLIC_SUPABASE_URL and publishable key plus DEMO_A_EMAIL/PASSWORD. It sends at most 15 requests (`POST /api/chat` and `DELETE` of the conversations it created), never
  uses the secret key, fixtures or reserved keys, and reports each question's status, claims, quotes and citations. Deterministic checks (status, key facts, forbidden text,
  cited sections, citation rows) are reported separately from the manual semantic review that every case still needs. HTTP 200 alone is never a pass.

## Reviewer access
Demo accounts do not exist yet. When the application is deployed, account emails and the live URL will be added here; passwords are never stored in this repository and are shared privately and rotated after review (`npm run seed-users -- --rotate`).
