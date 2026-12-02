import "./env";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { openAiVerifierModel } from "@/lib/rag/verifier";
import { redactHosts } from "@/lib/eval/redact";
import { renderVerifierSmoke, runVerifierSmoke } from "./verifier-smoke-lib";

// E6: PREPARED, NOT EXECUTED. A capped real-API smoke of a candidate verifier model. Default is a DRY RUN that prints the plan and makes no
// call; real calls need --execute, an explicit --model and --max-calls, and a separate approval from the user.
//   npm run verifier-smoke -- --model=<name> --max-calls=<n>             dry run
//   npm run verifier-smoke -- --model=<name> --max-calls=<n> --execute   real calls (needs OPENAI_API_KEY; OPENAI_BASE_URL must be unset)
const arg = (n: string) => process.argv.slice(2).find((a) => a.startsWith(`--${n}=`))?.slice(n.length + 3);
async function main() {
  const model = arg("model"), cap = Number(arg("max-calls")), execute = process.argv.includes("--execute");
  if (!model) { console.error("--model=<name> is required (this script never chooses a model)"); process.exit(2); }
  if (!Number.isInteger(cap) || cap < 1 || cap > 10) { console.error("--max-calls must be an integer from 1 to 10 (one baseline call plus at most five effort probes)"); process.exit(2); }
  if (!execute) { console.error(`DRY RUN: would make at most ${cap} verifier call(s) to ${model}: one baseline (temperature 0, strict schema), then efforts none, minimal, low, medium, high until one is accepted. No call was made. Add --execute after approval.`); return; }
  if (process.env.OPENAI_BASE_URL?.trim()) { console.error("refusing a real run while OPENAI_BASE_URL is set"); process.exit(2); }
  if (!process.env.OPENAI_API_KEY) { console.error("BLOCKED: OPENAI_API_KEY is not set"); process.exit(2); }
  const apiKey = process.env.OPENAI_API_KEY;
  const rep = await runVerifierSmoke({ model, label: "REAL API", makeModel: (effort) => openAiVerifierModel({ apiKey, model, reasoningEffort: effort }), maxCalls: cap });
  const text = redactHosts(renderVerifierSmoke(rep));
  console.log(text);
  const out = path.resolve(arg("out") ?? path.join(__dirname, "../eval/results/verifier-smoke.latest.md"));
  mkdirSync(path.dirname(out), { recursive: true });
  writeFileSync(out, text);
  process.exit(rep.blocker && rep.lowestAccepted === null ? 1 : 0);
}
main().catch((e) => { console.error(e instanceof Error ? e.message : "verifier smoke failed"); process.exit(1); });
