import type { SupabaseClient } from "@supabase/supabase-js";
import { toClientAnswer } from "./sanitize";

// Session list, get, rename and delete. All of these use the USER-SCOPED client, so Row Level Security decides what is
// visible: another user's session is indistinguishable from a missing one (A4, A10). No secret-key client here.
export interface SessionSummary { id: string; title: string; created_at: string; updated_at: string }

export async function listSessions(supabase: SupabaseClient, limit = 100): Promise<SessionSummary[]> {
  const { data, error } = await supabase.from("chat_sessions").select("id, title, created_at, updated_at")
    .order("updated_at", { ascending: false }).limit(limit);
  if (error) throw new Error("listing sessions failed");
  return (data ?? []) as SessionSummary[];
}

export interface SessionDetail extends SessionSummary { messages: unknown[] }

export async function getSession(supabase: SupabaseClient, id: string): Promise<SessionDetail | null> {
  const s = await supabase.from("chat_sessions").select("id, title, created_at, updated_at").eq("id", id).maybeSingle();
  if (s.error) throw new Error("reading session failed");
  if (!s.data) return null;
  const m = await supabase.from("messages")
    .select("id, role, content, status, answer, created_at, citations(id, section_id, section_key, kind, quote_fragments, ordinal)")   // never `verification`: it carries the verifier's internal reasons
    .eq("session_id", id).order("created_at", { ascending: true });
  if (m.error) throw new Error("reading messages failed");
  const messages = (m.data ?? []).map((row) => {
    const r = row as { citations?: { ordinal: number }[]; answer?: unknown };
    return { ...row, answer: toClientAnswer(r.answer), citations: [...(r.citations ?? [])].sort((a, b) => a.ordinal - b.ordinal) };
  });
  return { ...(s.data as SessionSummary), messages };
}

// Only the title column is ever sent (the grant allows nothing else). RLS makes a foreign session match no row.
export async function renameSession(supabase: SupabaseClient, id: string, title: string): Promise<SessionSummary | null> {
  const { data, error } = await supabase.from("chat_sessions").update({ title }).eq("id", id)
    .select("id, title, created_at, updated_at");
  if (error) throw new Error("renaming session failed");
  return (data?.[0] as SessionSummary | undefined) ?? null;
}

export async function deleteSession(supabase: SupabaseClient, id: string): Promise<boolean> {
  const { data, error } = await supabase.from("chat_sessions").delete().eq("id", id).select("id");
  if (error) throw new Error("deleting session failed");
  return (data?.length ?? 0) > 0;
}

// Duplicate-turn guard: a session whose newest message is a user message younger than this is still being answered.
export const PENDING_TURN_WINDOW_MS = 120_000;   // equals maxDuration
export async function hasPendingTurn(supabase: SupabaseClient, sessionId: string, nowMs: number): Promise<boolean> {
  const { data, error } = await supabase.from("messages").select("role, created_at").eq("session_id", sessionId)
    .order("created_at", { ascending: false }).limit(1);
  if (error) throw new Error("reading pending turn failed");
  const last = data?.[0] as { role: string; created_at: string } | undefined;
  return Boolean(last && last.role === "user" && nowMs - Date.parse(last.created_at) < PENDING_TURN_WINDOW_MS);
}
