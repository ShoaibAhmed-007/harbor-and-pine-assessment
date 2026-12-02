import { NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";

// A10 availability: public 200 with no DB work; with the cron secret, one SELECT keeps Supabase active.
export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET;
  const auth = request.headers.get("authorization");
  if (!secret || auth !== `Bearer ${secret}`) {
    return NextResponse.json({ ok: true });
  }
  const { error } = await createAdminClient().from("sop_documents").select("id", { head: true, count: "exact" }).limit(1);
  return NextResponse.json({ ok: !error, db: error ? "error" : "ok" }, { status: error ? 503 : 200 });
}
