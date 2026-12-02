import type { NextRequest } from "next/server";
import { z } from "zod";
import { requireUser } from "@/lib/auth";
import { apiError, apiJson } from "@/lib/api/http";
import { PROPERTY_IDS } from "@/lib/shared/properties";
import { MAX_QUERY, listLibrary } from "@/lib/sops/library";

// GET /api/sops[?q=<text>][&property=<id>]: the active SOP documents (stored metadata) or, with q, the matches in titles, headings and shown text.
// Read-only, user-scoped client (RLS). Property views follow the same applicability and display rules as the source cards.
const Query = z.object({ q: z.string().trim().max(MAX_QUERY).optional(), property: z.enum(PROPERTY_IDS).optional() });
export async function GET(req: NextRequest) {
  const auth = await requireUser();
  if ("error" in auth) return auth.error;
  const p = req.nextUrl.searchParams;
  const parsed = Query.safeParse({ q: p.get("q") ?? undefined, property: p.get("property") ?? undefined });
  if (!parsed.success) return apiError(400, "invalid_request", "q must be at most 100 characters and property must be a valid property.");
  try { return apiJson(await listLibrary(auth.supabase, parsed.data)); }
  catch { return apiError(500, "internal_error", "Something went wrong. Please try again."); }
}
