import type { SupabaseClient } from "@supabase/supabase-js";
import { buildNameMasks } from "./numbers";

// D3 name-phrase masks come from the active corpus and are cached by corpus version: the set of active
// (doc_key, version) pairs. A new ingestion changes the fingerprint, so the cache refreshes itself.
const cache = new Map<string, string[]>();

export async function getNameMasks(supabase: SupabaseClient): Promise<string[]> {
  const docs = await supabase.from("sop_documents").select("doc_key, version").eq("status", "active");
  if (docs.error) throw new Error("reading corpus version failed");
  const fingerprint = (docs.data ?? []).map((d) => `${d.doc_key}:${d.version}`).sort().join("|");
  const hit = cache.get(fingerprint);
  if (hit) return hit;
  const secs = await supabase.from("sop_sections").select("section_key, embed_text").eq("is_active", true);
  if (secs.error) throw new Error("reading sections for name masks failed");
  const masks = buildNameMasks((secs.data ?? []) as { section_key: string; embed_text: string }[]);
  if (cache.size >= 4) cache.clear();
  cache.set(fingerprint, masks);
  return masks;
}
export function clearNameMaskCache() { cache.clear(); }
