import type { NextRequest } from "next/server";
import { z } from "zod";
import { requireUser } from "@/lib/auth";
import { apiError, apiJson } from "@/lib/api/http";
import { PROPERTY_IDS } from "@/lib/shared/properties";
import { getLibraryDocument } from "@/lib/sops/library";

// GET /api/sops/{docKey}[?property=<id>]: one active SOP with its stored sections in order. Read-only, user-scoped (RLS).
const Params = z.object({ docKey: z.string().regex(/^[A-Za-z0-9-]{1,40}$/), property: z.enum(PROPERTY_IDS).optional() });
export async function GET(req: NextRequest, ctx: { params: Promise<{ docKey: string }> }) {
  const auth = await requireUser();
  if ("error" in auth) return auth.error;
  const parsed = Params.safeParse({ docKey: (await ctx.params).docKey, property: req.nextUrl.searchParams.get("property") ?? undefined });
  if (!parsed.success) return apiError(400, "invalid_request", "docKey or property is not valid.");
  try {
    const doc = await getLibraryDocument(auth.supabase, parsed.data.docKey, parsed.data.property);
    return doc ? apiJson(doc) : apiError(404, "not_found", "That SOP was not found.");
  } catch { return apiError(500, "internal_error", "Something went wrong. Please try again."); }
}
