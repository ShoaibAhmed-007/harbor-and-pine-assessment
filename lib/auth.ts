import "server-only";
import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";

export type AuthedUser = { id: string; email: string | null };

// A10: API routes use getUser() (server-confirmed; revoked sessions fail). Never getSession().
export async function requireUser(): Promise<
  { user: AuthedUser; supabase: Awaited<ReturnType<typeof createClient>> } | { error: NextResponse }
> {
  const supabase = await createClient();
  const { data, error } = await supabase.auth.getUser();
  if (error || !data.user) {
    return { error: NextResponse.json({ error: "unauthorized" }, { status: 401 }) };
  }
  return { user: { id: data.user.id, email: data.user.email ?? null }, supabase };
}

export async function requireAdmin() {
  const r = await requireUser();
  if ("error" in r) return r;
  const { data, error } = await r.supabase.from("profiles").select("role").eq("id", r.user.id).single();
  if (error || data?.role !== "admin") {
    return { error: NextResponse.json({ error: "forbidden" }, { status: 403 }) };
  }
  return r;
}
