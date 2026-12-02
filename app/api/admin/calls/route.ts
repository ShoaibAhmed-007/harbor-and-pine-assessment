import { handleListCalls } from "@/lib/admin/handler";
import { productionAdminDeps } from "../deps";

// The last 100 llm_calls rows (SPEC A10 and M4 task 2). Admin only; read through the user-scoped client.
export async function GET() {
  return handleListCalls(productionAdminDeps());
}
