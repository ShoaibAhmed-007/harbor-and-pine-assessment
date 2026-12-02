import { handleListRuns } from "@/lib/admin/handler";
import { productionAdminDeps } from "../deps";

export async function GET() {
  return handleListRuns(productionAdminDeps());
}
