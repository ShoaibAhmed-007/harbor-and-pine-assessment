import { requireUser } from "@/lib/auth";
import { apiError, apiJson } from "@/lib/api/http";
import { listSessions } from "@/lib/chat/sessions";

// User-scoped client only: RLS returns the caller's own sessions.
export async function GET() {
  const auth = await requireUser();
  if ("error" in auth) return auth.error;
  try { return apiJson({ sessions: await listSessions(auth.supabase) }); }
  catch { return apiError(500, "internal_error", "Something went wrong. Please try again."); }
}
