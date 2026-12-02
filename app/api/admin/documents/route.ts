import { handleListDocuments } from "@/lib/admin/handler";
import { productionAdminDeps } from "../deps";

export async function GET() {
  return handleListDocuments(productionAdminDeps());
}
