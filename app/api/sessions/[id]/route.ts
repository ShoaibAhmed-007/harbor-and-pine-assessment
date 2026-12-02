import type { NextRequest } from "next/server";
import { requireUser } from "@/lib/auth";
import { apiError, apiJson } from "@/lib/api/http";
import { RenameRequestSchema, SessionIdSchema, issuesOf } from "@/lib/chat/schemas";
import { deleteSession, getSession, renameSession } from "@/lib/chat/sessions";

// All three operations use the user-scoped client (RLS). A malformed id and another user's session both look "not found".
const notFound = () => apiError(404, "session_not_found", "Conversation not found.");
const failed = () => apiError(500, "internal_error", "Something went wrong. Please try again.");

export async function GET(_req: NextRequest, ctx: RouteContext<"/api/sessions/[id]">) {
  const auth = await requireUser();
  if ("error" in auth) return auth.error;
  const id = SessionIdSchema.safeParse((await ctx.params).id);
  if (!id.success) return notFound();
  try {
    const s = await getSession(auth.supabase, id.data);
    return s ? apiJson({ session: s }) : notFound();
  } catch { return failed(); }
}

export async function PATCH(req: NextRequest, ctx: RouteContext<"/api/sessions/[id]">) {
  const auth = await requireUser();
  if ("error" in auth) return auth.error;
  const id = SessionIdSchema.safeParse((await ctx.params).id);
  if (!id.success) return notFound();
  let json: unknown;
  try { json = await req.json(); } catch { return apiError(400, "invalid_json", "Request body must be valid JSON."); }
  const body = RenameRequestSchema.safeParse(json);
  if (!body.success) return apiError(400, "invalid_request", "The request is not valid.", { issues: issuesOf(body.error) });
  try {
    const s = await renameSession(auth.supabase, id.data, body.data.title);
    return s ? apiJson({ session: s }) : notFound();
  } catch { return failed(); }
}

export async function DELETE(_req: NextRequest, ctx: RouteContext<"/api/sessions/[id]">) {
  const auth = await requireUser();
  if ("error" in auth) return auth.error;
  const id = SessionIdSchema.safeParse((await ctx.params).id);
  if (!id.success) return notFound();
  try {
    return (await deleteSession(auth.supabase, id.data)) ? new Response(null, { status: 204, headers: { "Cache-Control": "no-store" } }) : notFound();
  } catch { return failed(); }
}
