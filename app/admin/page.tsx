import Link from "next/link";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import AdminApp from "@/components/admin/AdminApp";

// proxy.ts already redirects anonymous visitors. This page re-checks the role through the user-scoped client (RLS applies);
// a non-admin sees a 403 notice and no admin data is fetched or rendered. Every admin API route calls requireAdmin as well.
export default async function AdminPage() {
  const supabase = await createClient();
  const { data } = await supabase.auth.getClaims();
  const uid = data?.claims?.sub;
  if (!uid) redirect("/login?next=%2Fadmin");
  const profile = await supabase.from("profiles").select("role").eq("id", uid).single();
  if (profile.error || profile.data?.role !== "admin") {
    return (
      <main className="mx-auto max-w-md flex-1 px-4 py-16 text-center">
        <h1 className="text-xl font-semibold">403 Forbidden</h1>
        <p className="mt-2 text-sm text-slate-700">You do not have access to the admin area.</p>
        <Link href="/" className="mt-4 inline-block rounded border border-slate-400 px-4 py-2 text-sm hover:bg-slate-100">Back to chat</Link>
      </main>
    );
  }
  return <AdminApp email={(data?.claims?.email as string | undefined) ?? ""} />;
}
