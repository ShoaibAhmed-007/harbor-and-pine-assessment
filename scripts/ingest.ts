import "./env";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { appEnv } from "@/lib/env";
import { parseSopMarkdown } from "@/lib/ingest/parse";
import { applyIngestion } from "@/lib/ingest/apply";
import { fakeEmbedder, openAiEmbedder } from "@/lib/ingest/embed";
import { checkIndex } from "@/lib/ingest/check-index";
import { scriptAdminClient } from "./admin-client";

// npm run ingest [-- --dry-run] [-- --fake-embeddings]   Reads /sops only (fixtures are ingested by the eval runner).
async function main() {
  const args = new Set(process.argv.slice(2));
  const env = appEnv();
  const dir = path.resolve(__dirname, "../sops");
  const files = readdirSync(dir).filter((f) => f.endsWith(".md")).sort();
  const docs = files.map((f) => parseSopMarkdown(readFileSync(path.join(dir, f), "utf8"), f));
  const fake = args.has("--fake-embeddings");
  if (fake && env === "production") throw new Error("--fake-embeddings is refused when APP_ENV=production");
  const embedder = fake ? fakeEmbedder() : openAiEmbedder({
    apiKey: process.env.OPENAI_API_KEY ?? "", model: process.env.OPENAI_EMBEDDING_MODEL ?? "text-embedding-3-small" });
  const admin = scriptAdminClient();
  const summary = await applyIngestion(admin, docs, { env, embedder, source: "folder", dryRun: args.has("--dry-run") });
  console.log(JSON.stringify({ added: summary.added, changed: summary.changed, unchanged: summary.unchanged.length,
    embedded: summary.embedded, reused: summary.reused, warnings: summary.warnings, errors: summary.errors,
    run_id: summary.run_id }, null, 2));
  if (summary.errors.length) process.exit(1);
  const problems = await checkIndex(admin, env);
  if (problems.length) { console.error("check-index FAILED\n" + problems.join("\n")); process.exit(1); }
  console.log("check-index OK");
}
main().catch((e) => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
