import { notFound, redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import LibraryApp from "@/components/library/LibraryApp";

export default async function LibraryDocumentPage({ params }: { params: Promise<{ docKey: string }> }) {
  const { docKey } = await params;
  if (!/^[A-Za-z0-9-]{1,40}$/.test(docKey)) notFound();
  const supabase = await createClient();
  const { data } = await supabase.auth.getClaims();
  if (!data?.claims?.sub) redirect(`/login?next=${encodeURIComponent(`/library/${docKey}`)}`);
  return <LibraryApp docKey={docKey} />;
}
