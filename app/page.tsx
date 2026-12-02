import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import ChatApp from "@/components/ChatApp";
import { sanitizeAsk } from "@/lib/shared/library";

// proxy.ts already redirects anonymous visitors; this check is defence in depth (the API routes remain the security boundary).
export default async function Home({ searchParams }: { searchParams?: Promise<{ ask?: string | string[] }> } = {}) {
  const supabase = await createClient();
  const { data } = await supabase.auth.getClaims();
  if (!data?.claims?.sub) redirect("/login");
  // The Admin link is a convenience: the role comes from the caller's own profile row (RLS), and /admin plus every admin API
  // route enforce access again on the server.
  const profile = await supabase.from("profiles").select("role").eq("id", data.claims.sub).single();
  // "Ask about this SOP" (SOP Library) pre-fills the composer from ?ask=; it is never sent automatically.
  const initialQuestion = sanitizeAsk((await searchParams)?.ask);
  return <ChatApp email={(data.claims.email as string | undefined) ?? ""} isAdmin={profile.data?.role === "admin"} initialQuestion={initialQuestion || undefined} />;
}
