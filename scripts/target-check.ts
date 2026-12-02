import "./env";
import { checkDatabaseTarget, checkTestTarget } from "../tests/guard/target-guard";

// Records the production guard's verdict BEFORE any remote operation. Prints the target host (a project reference is not a secret),
// the mode and the reasons, never keys, passwords or tokens. Exit 0 only when the target is positively identified as hp-dev
// (or the local stack); every doubt is a refusal.
//   npm run target-check            API target (the same guard the RLS and integration suites run)
//   npm run target-check -- --db    additionally the database identity used by psql (PGHOST, PGUSER)
const env = process.env as Record<string, string | undefined>;
const show = (k: string) => `${k}: ${env[k] === undefined || env[k] === "" ? "unset" : "set"}`;
const api = checkTestTarget(env);
console.log(api.ok ? `API target: ACCEPTED (${api.mode}) host=${api.host}` : `API target: REFUSED (${api.reason})`);
console.log([show("PROD_SUPABASE_URL"), `APP_ENV: ${env.APP_ENV ?? "unset"}`].join("; "));
let ok = api.ok;
if (process.argv.includes("--db")) {
  const db = checkDatabaseTarget(env);
  console.log(db.ok ? `Database target: ACCEPTED (${db.mode}) host=${db.host}` : `Database target: REFUSED (${db.reason})`);
  ok = ok && db.ok;
}
process.exit(ok ? 0 : 1);
