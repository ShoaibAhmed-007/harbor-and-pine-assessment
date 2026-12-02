import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import type { SupabaseClient } from "@supabase/supabase-js";
import { clients } from "../rls/helpers";
import { applyIngestion, softDelete } from "@/lib/ingest/apply";
import { checkIndex } from "@/lib/ingest/check-index";
import { fakeEmbedder } from "@/lib/ingest/embed";
import { parseSopMarkdown } from "@/lib/ingest/parse";
import { getSources } from "@/lib/chat/sources";
import { clearNameMaskCache } from "@/lib/rag/masks";
import type { ChatModel } from "@/lib/rag/generate";
import { askPersisted } from "@/lib/eval/persisted-ask";
import { runLifecycle } from "@/lib/eval/lifecycle";
import { scriptedVerifier } from "../unit/verifier-fixtures";

// G33 and G34 end to end against the isolated LOCAL database (fake embeddings, a scripted model that quotes what it is given): the runner's
// real persistence, ingestion, check-index, RLS and source-card currency logic. This is the local equivalent only; the hp-dev run needs
// real models and is outside the approved schedule.
const LOCAL = Boolean(process.env.TEST_JWT_SECRET);
const ROOT = path.resolve(__dirname, "../..");

// A model that answers from the prompt: it finds the section it needs, quotes the line (and the table header when the line is a row).
const quoting: ChatModel = { model: "scripted-chat", generate: async (req) => {
  const sections = [...req.user.matchAll(/<sop_section handle='(S\d+)' key='([^']+)'[^>]*>\n([\s\S]*?)\n<\/sop_section>/g)].map((m) => ({ handle: m[1], key: m[2], body: m[3] }));
  const reply = (claims: unknown[], span: string) => ({ text: JSON.stringify({ asks: [{ id: "a1", question_span: span }], asker_role_claim: false, claims, relationships: [], not_covered: claims.length ? [] : [{ ask_id: "a1", reason: "absent", handle: null, quote_fragments: null }] }),
    promptTokens: 10, completionTokens: 10, latencyMs: 1, finishReason: "stop" as const, refusal: null, model: "scripted-chat" });
  const fee = sections.find((s) => s.key === "SOP02#5.1");
  if (/late check-out\?/i.test(req.user) && fee) {
    const lines = fee.body.split("\n");
    const header = lines.find((l) => l.trim().startsWith("|"))!.trim(), row = lines.find((l) => /Late check-out/.test(l) && l.includes("1:30"))!.trim();
    const amount = /\$(\d+)/.exec(row)![1];
    return reply([{ id: "c1", ask_id: "a1", kind: "fact", text: `The 1:30 PM late check-out fee is $${amount}.`, handle: fee.handle, quote_fragments: [header, row], actor: null, template_id: null }], "fee for a 1:30 PM late check-out");
  }
  const umb = sections.find((s) => s.key === "SOP98#1");
  if (umb) return reply([{ id: "c1", ask_id: "a1", kind: "fact", text: "Loans are limited to 2 days.", handle: umb.handle, quote_fragments: ["Loans are limited to 2 days"], actor: null, template_id: null }], "borrow the evaluation umbrella");
  return reply([], "borrow the evaluation umbrella");
} };

describe.skipIf(!LOCAL)("G33 / G34 lifecycle runner against the local database", () => {
  let admin: SupabaseClient, a: SupabaseClient, aId: string;
  const sessions: string[] = [];
  beforeAll(async () => {
    ({ admin, a, aId } = await clients());
    const dir = path.join(ROOT, "sops");
    const docs = readdirSync(dir).filter((f) => f.endsWith(".md")).sort().map((f) => parseSopMarkdown(readFileSync(path.join(dir, f), "utf8"), f));
    expect((await applyIngestion(admin, docs, { env: "development", embedder: fakeEmbedder(), source: "folder" })).errors).toEqual([]);
    await softDelete(admin, ["SOP98"]).catch(() => undefined);
  });
  beforeEach(() => clearNameMaskCache());
  afterAll(async () => { for (const id of sessions) await admin.from("chat_sessions").delete().eq("id", id); await admin.from("rate_limits").delete().like("key", "chat:%"); });

  it("passes every step, keeps check-index clean after every operation, and restores the corpus", async () => {
    const sop02 = readdirSync(path.join(ROOT, "sops")).find((f) => f.startsWith("02-"))!;
    const embedder = fakeEmbedder(), verifier = scriptedVerifier();
    const r = await runLifecycle({
      sop02: { filename: sop02, markdown: readFileSync(path.join(ROOT, "sops", sop02), "utf8") }, parse: parseSopMarkdown,
      fixture98: parseSopMarkdown(readFileSync(path.join(ROOT, "eval/fixtures/98-eval-umbrella-fixture.md"), "utf8"), "98-eval-umbrella-fixture.md"),
      ingest: async (docs) => applyIngestion(admin, docs, { env: "development", embedder, source: "folder" }),
      softDelete: async (keys) => { await softDelete(admin, keys); },
      checkIndex: () => checkIndex(admin, "development"),
      ask: async (_id, question) => { const x = await askPersisted({ admin, userId: aId, question, deps: { supabase: a, embedder, model: quoting, verifier } }); sessions.push(x.sessionId); return x.outcome; },
      activeSectionId: async (k) => (await admin.from("sop_sections").select("id").eq("section_key", k).eq("is_active", true).limit(1)).data?.[0]?.id ?? null,
      inactiveAmong: async (ids) => (ids.length ? ((await admin.from("sop_sections").select("id, is_active").in("id", ids)).data ?? []).filter((x) => !x.is_active).map((x) => x.id as string) : []),
      currency: async (id) => (await getSources(a, [id]))[0]?.currency.state ?? "unavailable",
      latestVersion: async (k) => (await admin.from("sop_documents").select("version").eq("doc_key", k).order("version", { ascending: false }).limit(1)).data?.[0]?.version ?? null,
      stopReason: () => null,
    });
    const failed = r.steps.filter((s) => !s.ok);
    expect(failed, JSON.stringify(failed)).toEqual([]);
    expect(r).toMatchObject({ pass: true, questionRuns: 3 });
    // the world is as the runner found it: the original SOP 02 is the active version again and SOP98 is deleted
    const fee = (await admin.from("sop_sections").select("content_md").eq("section_key", "SOP02#5.1").eq("is_active", true).single()).data!.content_md as string;
    expect(fee).toMatch(/\$40/); expect(fee).not.toMatch(/\$45/);
    expect((await admin.from("sop_documents").select("status").eq("doc_key", "SOP98").order("version", { ascending: false }).limit(1)).data![0].status).toBe("deleted");
    expect(await checkIndex(admin, "development")).toEqual([]);
  }, 60_000);
});
