import "./env";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { openAiChatModel } from "@/lib/rag/generate";
import { loadSmokeCorpus } from "./smoke-corpus";
import { renderSmokeReport, reportOk, runModelSmoke } from "./model-smoke-lib";

// Real-API smoke test for a candidate chat model. Needs OPENAI_API_KEY (from the environment or the env file); the model name
// is passed explicitly so no model is ever configured by this script.
//   npm run model-smoke -- --model=<name> [--max-calls=8] [--out=<file>]
//   npm run model-smoke -- --model=scripted-local --local-fake      (validates the harness against scripts/dev-e2e; NOT a real result)
const arg = (n: string) => process.argv.slice(2).find((a) => a.startsWith(`--${n}=`))?.slice(n.length + 3);
async function main() {
  const model = arg("model"), fake = process.argv.includes("--local-fake");
  const base = process.env.OPENAI_BASE_URL?.trim();
  if (!model) { console.error("usage: --model=<name> is required (no default model is configured here)"); process.exit(2); }
  if (fake) {
    if (!base || !/^http:\/\/(127\.0\.0\.1|localhost)[:/]/.test(base)) { console.error("--local-fake requires OPENAI_BASE_URL on a loopback address"); process.exit(2); }
  } else {
    if (base) { console.error("refusing a real run while OPENAI_BASE_URL is set: unset it, or pass --local-fake for harness validation"); process.exit(2); }
    if (!process.env.OPENAI_API_KEY) { console.error("BLOCKED: OPENAI_API_KEY is not set"); process.exit(2); }
  }
  const apiKey = fake ? "sk-local-fake" : process.env.OPENAI_API_KEY!;
  const corpus = loadSmokeCorpus(path.resolve(__dirname, "../sops"));
  const report = await runModelSmoke({ model, label: fake ? "LOCAL FAKE (not a real API result)" : "REAL API",
    makeModel: (temperature) => openAiChatModel({ apiKey, model, temperature }), corpus, maxCalls: Number(arg("max-calls") ?? 8) });
  const text = renderSmokeReport(report);
  console.log(text);
  const out = path.resolve(arg("out") ?? path.join(__dirname, "../eval/results", "model-smoke.latest.md"));
  mkdirSync(path.dirname(out), { recursive: true });
  writeFileSync(out, text);
  process.exit(reportOk(report) ? 0 : 1);
}
main().catch((e) => { console.error(e instanceof Error ? e.message : "model smoke failed"); process.exit(1); });
