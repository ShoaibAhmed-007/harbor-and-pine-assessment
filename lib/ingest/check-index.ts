import type { SupabaseClient } from "@supabase/supabase-js";
import type { AppEnv } from "@/lib/env";
import { RESERVED_KEY } from "./apply";

// A5 step 9. Returns a list of problems; empty means healthy.
export async function checkIndex(admin: SupabaseClient, env: AppEnv): Promise<string[]> {
  const problems: string[] = [];
  const fail = (m: string) => problems.push(m);

  const { data: docs, error: e1 } = await admin.from("sop_documents").select("id, doc_key, status");
  if (e1) return [`cannot read sop_documents: ${e1.message}`];
  const active = new Map<string, number>();
  for (const d of docs!) if (d.status === "active") active.set(d.doc_key, (active.get(d.doc_key) ?? 0) + 1);
  for (const [k, n] of active) if (n > 1) fail(`${k} has ${n} active versions`);
  const activeDocIds = new Set(docs!.filter((d) => d.status === "active").map((d) => d.id));
  if (env === "production") {
    for (const d of docs!) if (RESERVED_KEY.test(d.doc_key)) fail(`reserved fixture key ${d.doc_key} exists in production`);
  }

  const { data: secs, error: e2 } = await admin.from("sop_sections")
    .select("id, document_id, section_key, part").eq("is_active", true);
  if (e2) return [...problems, `cannot read sop_sections: ${e2.message}`];
  const seenKeys = new Set<string>();
  for (const s of secs!) {
    if (!activeDocIds.has(s.document_id)) fail(`active section ${s.section_key} under a non-active document`);
    const k = `${s.section_key}#part${s.part}`;
    if (seenKeys.has(k)) fail(`duplicate active section ${s.section_key} part ${s.part}`);
    seenKeys.add(k);
  }
  for (const id of activeDocIds) {
    if (!secs!.some((s) => s.document_id === id)) fail(`active document ${id} has no active sections`);
  }

  const noEmb = await admin.from("sop_sections").select("id", { count: "exact", head: true })
    .eq("is_active", true).is("embedding", null);
  if (noEmb.error) fail(`embedding check failed: ${noEmb.error.message}`);
  else if (noEmb.count) fail(`${noEmb.count} active sections have no embedding`);
  const noTsv = await admin.from("sop_sections").select("id", { count: "exact", head: true })
    .eq("is_active", true).is("tsv", null);
  if (noTsv.error) fail(`tsvector check failed: ${noTsv.error.message}`);
  else if (noTsv.count) fail(`${noTsv.count} active sections have no tsvector`);

  const audit = await admin.rpc("audit_privileges");
  if (audit.error) fail(`audit_privileges failed: ${audit.error.message}`);
  else for (const r of audit.data as { object: string; problem: string }[]) fail(`privilege: ${r.object}: ${r.problem}`);

  return problems;
}
