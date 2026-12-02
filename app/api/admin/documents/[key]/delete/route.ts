import type { NextRequest } from "next/server";
import { handleDelete } from "@/lib/admin/handler";
import { productionAdminDeps } from "../../../deps";

export async function POST(req: NextRequest, ctx: RouteContext<"/api/admin/documents/[key]/delete">) {
  return handleDelete(req, productionAdminDeps(), (await ctx.params).key);
}
