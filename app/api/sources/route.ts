import type { NextRequest } from "next/server";
import { requireUser } from "@/lib/auth";
import { apiError, apiJson } from "@/lib/api/http";
import { z } from "zod";
import { MAX_SOURCE_IDS, getSources } from "@/lib/chat/sources";
import { PROPERTY_IDS } from "@/lib/shared/properties";

// GET /api/sources?ids=<uuid>,<uuid>: read-only details for the UI's source cards (user-scoped client, RLS).
const Ids = z.string().min(1).transform((s) => s.split(",")).pipe(z.array(z.uuid()).min(1).max(MAX_SOURCE_IDS));

export async function GET(req: NextRequest) {
  const auth = await requireUser();
  if ("error" in auth) return auth.error;
  const parsed = Ids.safeParse(req.nextUrl.searchParams.get("ids") ?? "");
  if (!parsed.success) return apiError(400, "invalid_request", `ids must be 1 to ${MAX_SOURCE_IDS} comma-separated UUIDs.`);
  const prop = req.nextUrl.searchParams.get("property");
  const property = prop === null ? { success: true as const, data: undefined } : z.enum(PROPERTY_IDS).safeParse(prop);
  if (!property.success) return apiError(400, "invalid_request", "property is not a valid property.");
  try { return apiJson({ sources: await getSources(auth.supabase, parsed.data, property.data) }); }
  catch { return apiError(500, "internal_error", "Something went wrong. Please try again."); }
}
