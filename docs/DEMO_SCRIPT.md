# Demo script (about 3 minutes). Everything here runs locally with scripted services unless marked REAL.

Nothing in Part 1 or 2 calls OpenAI or any hosted Supabase project. Note: `scripts/local-stack.sh up` removes and recreates its own containers.

## Part 1: no services (1 min), from the repository root
1. `npm run validate-golden` : the 30 golden cases and the 4 injection variants are consistent with the real SOPs (zero problems).
2. `npx vitest run --project unit tests/unit/rag-m2-pipeline.test.ts tests/unit/rag-m2-tier2.test.ts tests/unit/rag-m2-rewrite.test.ts tests/unit/rag-m2-retrieval.test.ts`
   Shows, with scripted models over the real SOP text: entailment drops a partial claim, one regeneration with a feedback block, Tier 2 over the full corpus only for a total verification failure or a suspected retrieval miss, the follow-up rewrite (raw question on any failure), cross-reference expansion (top 5, depth 1, at most 6 added).
3. `npm run eval -- --phase=baseline --preflight-only` : the evaluation refuses to start (names only, no values) until models, caps and prices are configured; `--phase=holdout` and a bare `npm run eval` are refused.

## Part 2: isolated local database (1 min)
Needs the isolated local Docker database stack (Postgres 16 + pgvector + PostgREST, `scripts/local-stack.sh`; its mock-role SQL is `tests/sql/supabase_mock.sql`). Export the variables printed by `scripts/local-stack.sh env` and run with `env -i` so no `.env.local` value reaches the guard:
`npx vitest run --project integration tests/integration/entailment-api.test.ts tests/integration/lifecycle-local.test.ts`
Shows: a persisted turn with entailment and regeneration; the verifier's reasons stored only in the private `verification_reasons` table (authenticated users and anonymous are denied through PostgREST); the G33/G34 lifecycle (new version, 'updated since', soft delete, 'removed', next version on re-add) with `check-index` clean after every operation.

## Part 3: browser, scripted gateway (optional, needs the user's go-ahead because it needs a local stack)
`node scripts/dev-e2e/server.mjs` (mock auth + REST on :54500, scripted OpenAI on :54501 that answers chat, entailment and rewrite requests). Build with `NEXT_PUBLIC_SUPABASE_URL=http://127.0.0.1:54500 OPENAI_BASE_URL=http://127.0.0.1:54501/v1 OPENAI_VERIFIER_MODEL=scripted-verifier OPENAI_VERIFIER_REASONING_EFFORT=omit` plus the local fake keys, sign in as `demo-a@example.test`, then ask: (1) "What is the earliest time a door code can be sent?" (answered, citation chip, source card); (2) "Does Bellview have EV charging?" (amber abstention citing the SOP's statement of absence); (3) "Who is allowed to cancel a booking?" (conflict banner, both sources, owners' recommendation); (4) a follow-up in the same conversation (rewrite). Admin link: /admin (documents, upload preview, editor, call log).

## REAL (blocked until approved): the production demo
Per SPEC M4: fresh session, log in, five questions including one abstention and one conflict, admin upload and edit with revert, a rate-limit check, logs visible. Needs the deployment (Vercel, a Supabase production project, migrations 1 to 5, ingestion with real embeddings, seeded accounts) and the chosen models.
