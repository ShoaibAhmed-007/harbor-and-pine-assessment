# Deployment checklist (Supabase production project + Vercel). Nothing here has been run: the application is not deployed yet.

Every step marked (YOU) needs the user's accounts or an explicit approval. Secrets are typed into the provider dashboards or a private env file outside the repo, never into chat, commits or shell history.

## 1. Supabase production project (YOU create the project; region near the Vercel region)
1. Settings > API Keys: copy the publishable and secret keys into a private env file (for example `~/the production project.env`, mode 600) with `APP_ENV=production`, `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`, `SUPABASE_SECRET_KEY`, `OPENAI_API_KEY`.
2. SQL editor: run the five files of `supabase/migrations/` in filename order (…0001 security_defaults, 0002 schema, 0003 functions, 0004 grants_rls, 20261202000001 verification_reasons). Then `select * from public.audit_privileges();` must return no rows.
3. Authentication: disable sign-ups; email confirmation off; Site URL = the Vercel URL (there is no OAuth or email callback route in the app).
4. From the repo, against the production project only, always with `--env-path=<that file>`: `npm run target-check`, `npm run ingest` (real embeddings, about 99 sections; run twice: the second reports 10 unchanged), `npm run check-index`.
5. `SEED_ADMIN_EMAIL=… SEED_DEMO_A_EMAIL=… SEED_DEMO_B_EMAIL=… npm run seed-users -- --env-path=<file>` (no eval user in production). Passwords go to a private file, never the terminal; share privately; rotate after review.

## 2. Vercel (YOU)
1. Import the GitHub repo; framework Next.js; Fluid compute ON (the chat route sets `maxDuration = 120`); build command and output are the defaults.
2. Environment variables (Production): `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`, `SUPABASE_SECRET_KEY`, `OPENAI_API_KEY`, `OPENAI_CHAT_MODEL`, `OPENAI_CHAT_TEMPERATURE` (only if the model rejects temperature 0: `omit`), `OPENAI_VERIFIER_MODEL`, `OPENAI_VERIFIER_REASONING_EFFORT`, `APP_ENV=production`, `CRON_SECRET` (a random string), optionally `OPENAI_EMBEDDING_MODEL=text-embedding-3-small`, `RETRIEVAL_*`, `TIER2_*`, `RATE_LIMIT_*`.
   Do NOT set: `OPENAI_BASE_URL`, `PROD_SUPABASE_URL`, `PROD_PROJECT_REF`, `HP_DEV_PROJECT_REF`, `DEMO_*`, `SEED_*`, `EVAL_*`, `PG*`, `TEST_*`.
   Without a verifier model and effort, `POST /api/chat` returns 503 by design; the login page and the rest still work.
3. Deploy. The daily cron in `vercel.json` calls `/api/health` with `Authorization: Bearer $CRON_SECRET`.

## 3. Verify the live URL (needs the real models)
1. `/login` loads; anonymous `/` redirects to `/login`; `GET /api/health` returns 200; anonymous `/api/chat` returns 401.
2. Log in as demo-a: G01, G02, G03, G19, G20 (`npm run golden-smoke -- --target=<url>`, at most 15 requests; needs the DEMO_* values in a private env file).
3. Admin: upload preview, edit, revert; call log; one conflict question and one abstention.
4. `npm run scan-bundle` on a local production build (it cannot scan a deployed site).
