import { handlePreview } from "@/lib/admin/handler";
import { productionAdminDeps } from "../deps";

// Read-only parse and diff; never embeds, never writes, not counted against the admin commit limit.
export async function POST(request: Request) {
  return handlePreview(request, productionAdminDeps());
}
