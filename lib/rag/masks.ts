import type { SupabaseClient } from "@supabase/supabase-js";
import { buildNameMasks } from "./numbers";
import { buildPropertyScope, type PropertyScope } from "./scope";

// D3 name-phrase masks come from the active corpus and are cached by corpus version: the set of active
// (doc_key, version) pairs. A new ingestion changes the fingerprint, so the cache refreshes itself.
export interface CorpusScope { nameMasks: string[]; propertyScope: PropertyScope }
const cache = new Map<string, CorpusScope>();

export async function getNameMasks(supabase: SupabaseClient): Promise<string[]> { return (await getCorpusScope(supabase)).nameMasks; }

// D3 name masks and D6 property names, from one read of the active corpus.
export async function getCorpusScope(supabase: SupabaseClient): Promise<CorpusScope> {
  const docs = await supabase.from("sop_documents").select("doc_key, version").eq("status", "active");
  if (docs.error) throw new Error("reading corpus version failed");
  const fingerprint = (docs.data ?? []).map((d) => `${d.doc_key}:${d.version}`).sort().join("|");
  const hit = cache.get(fingerprint);
  if (hit) return hit;
  const secs = await supabase.from("sop_sections").select("section_key, embed_text").eq("is_active", true);
  if (secs.error) throw new Error("reading sections for name masks failed");
  const rows = (secs.data ?? []) as { section_key: string; embed_text: string }[];
  const scope: CorpusScope = { nameMasks: buildNameMasks(rows), propertyScope: buildPropertyScope(rows) };
  if (cache.size >= 4) cache.clear();
  cache.set(fingerprint, scope);
  return scope;
}
export function clearNameMaskCache() { cache.clear(); }
