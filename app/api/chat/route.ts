import { handleChat } from "@/lib/chat/handler";
import { productionChatDeps } from "@/lib/chat/deps";

// A10: the pipeline holds a 90 s deadline; the function may run up to 120 s (Fluid compute) so persistence can finish.
export const maxDuration = 120;

export async function POST(request: Request) {
  return handleChat(request, productionChatDeps());
}
