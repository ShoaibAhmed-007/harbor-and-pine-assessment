import "./env";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { signInForCookieHeader } from "./session-cookies";
import { renderGoldenReport, runGoldenSmoke } from "./golden-smoke-lib";
import type { GoldenCase } from "@/lib/rag/retrieval-metrics";

// Read-only golden-question smoke against a deployed app (A12 --target smoke set: G01, G02, G03, G19, G20).
//   npm run golden-smoke -- --target=https://<app-url> [--out=<file>] [--label=<text>]
// Needs (environment or env file): NEXT_PUBLIC_SUPABASE_URL, NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY of the TARGET project and
// DEMO_A_EMAIL / DEMO_A_PASSWORD of a real demo user. It uses no secret key and writes nothing but chat conversations that it removes.
const arg = (n: string) => process.argv.slice(2).find((a) => a.startsWith(`--${n}=`))?.slice(n.length + 3);
async function main() {
  const target = arg("target");
  if (!target) { console.error("usage: --target=<app url> is required"); process.exit(2); }
  const need = ["NEXT_PUBLIC_SUPABASE_URL", "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "DEMO_A_EMAIL", "DEMO_A_PASSWORD"].filter((k) => !process.env[k]);
  if (need.length) { console.error(`BLOCKED: missing ${need.join(", ")}`); process.exit(2); }
  const cookieHeader = await signInForCookieHeader({ url: process.env.NEXT_PUBLIC_SUPABASE_URL!, publishableKey: process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!,
    email: process.env.DEMO_A_EMAIL!, password: process.env.DEMO_A_PASSWORD! });
  const golden = JSON.parse(readFileSync(path.resolve(__dirname, "../eval/golden.json"), "utf8")) as GoldenCase[];
  const result = await runGoldenSmoke({ target, cookieHeader, golden, log: (l) => console.error(l) });
  const text = renderGoldenReport(result, arg("label") ?? "REAL RUN against the target above");
  console.log(text);
  const out = path.resolve(arg("out") ?? path.join(__dirname, "../eval/results", "golden-smoke.latest.md"));
  mkdirSync(path.dirname(out), { recursive: true });
  writeFileSync(out, text);
  process.exit(result.deterministicPass ? 0 : 1);
}
main().catch((e) => { console.error(e instanceof Error ? e.message : "golden smoke failed"); process.exit(1); });
