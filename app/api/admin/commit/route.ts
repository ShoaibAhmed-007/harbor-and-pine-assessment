import { handleCommit } from "@/lib/admin/handler";
import { productionAdminDeps } from "../deps";

// Embedding new sections and applying them can take a few seconds; well under the chat route's 120 s.
export const maxDuration = 60;

export async function POST(request: Request) {
  return handleCommit(request, productionAdminDeps());
}
