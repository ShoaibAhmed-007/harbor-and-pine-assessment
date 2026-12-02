import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import LibraryApp from "@/components/library/LibraryApp";

// proxy.ts already redirects anonymous visitors; this check is defence in depth. /api/sops* calls requireUser and is the security boundary.
export default async function LibraryPage() {
  const supabase = await createClient();
  const { data } = await supabase.auth.getClaims();
  if (!data?.claims?.sub) redirect("/login?next=%2Flibrary");
  return <LibraryApp />;
}
