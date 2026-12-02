import type { NextRequest } from "next/server";
import { handleDocumentDetail } from "@/lib/admin/handler";
import { productionAdminDeps } from "../../deps";

export async function GET(_req: NextRequest, ctx: RouteContext<"/api/admin/documents/[key]">) {
  return handleDocumentDetail(productionAdminDeps(), (await ctx.params).key);
}
