import "./env";
import path from "node:path";
import { appEnv } from "@/lib/env";
import { scriptAdminClient } from "./admin-client";
import { ACCOUNT_KEYS, seedUsers, type AccountKey, type SeedAdmin } from "./seed-users-lib";

// A10: creates pre-confirmed accounts with generated passwords. Passwords are written to a private file, never printed.
//   npm run seed-users [-- --rotate] [-- --credentials-file=<path outside the repo>] [-- --only=demo-a,demo-b]
// --only creates just the named accounts (admin, demo-a, demo-b, eval), requires none of the others, and stops if any named account already exists.
// Emails come from SEED_* variables. Re-running keeps existing passwords unless --rotate is passed.
async function main() {
  const arg = process.argv.slice(2).find((a) => a.startsWith("--credentials-file="));
  const onlyArg = process.argv.slice(2).find((a) => a.startsWith("--only="));
  const only = onlyArg ? (onlyArg.slice("--only=".length).split(",").map((x) => x.trim()).filter(Boolean) as AccountKey[]) : null;
  if (only && only.some((k) => !(ACCOUNT_KEYS as readonly string[]).includes(k))) throw new Error("unknown account in --only");
  await seedUsers(scriptAdminClient() as unknown as SeedAdmin, {
    rotate: process.argv.includes("--rotate"), env: appEnv(), only, repoRoot: path.resolve(__dirname, ".."),
    credentialsFile: arg ? arg.slice("--credentials-file=".length) : null,
    emails: { admin: process.env.SEED_ADMIN_EMAIL, demoA: process.env.SEED_DEMO_A_EMAIL, demoB: process.env.SEED_DEMO_B_EMAIL, eval: process.env.SEED_EVAL_EMAIL },
  }, { log: (l) => console.log(l) });
}
main().catch((e) => { console.error(e instanceof Error ? e.message : "seeding failed"); process.exit(1); });
