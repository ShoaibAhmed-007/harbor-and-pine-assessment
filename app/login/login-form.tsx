"use client";

import { useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { createClient } from "@/lib/supabase/browser";

export default function LoginForm() {
  const router = useRouter();
  const params = useSearchParams();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const { error } = await createClient().auth.signInWithPassword({ email, password });
    setBusy(false);
    if (error) {
      setError("Sign-in failed. Check your email and password.");
      return;
    }
    const next = params.get("next");
    // Only allow same-site relative redirects.
    router.replace(next && next.startsWith("/") && !next.startsWith("//") ? next : "/");
    router.refresh();
  }

  return (
    <form onSubmit={onSubmit} className="space-y-4">
      <label className="block text-sm">
        <span className="text-sm font-medium text-[var(--ink-g)]">Email</span>
        <input type="email" required autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)}
          className="mt-1.5 w-full rounded-lg border border-[#B9BCA9] bg-[#FBFAF4] px-3.5 py-2.5 text-[var(--ink-g)] transition-colors hover:border-[var(--moss)] focus:border-[var(--rf-3)] focus:outline-2 focus:outline-[var(--rf-3)]" />
      </label>
      <label className="block text-sm">
        <span className="text-sm font-medium text-[var(--ink-g)]">Password</span>
        <input type="password" required autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)}
          className="mt-1.5 w-full rounded-lg border border-[#B9BCA9] bg-[#FBFAF4] px-3.5 py-2.5 text-[var(--ink-g)] transition-colors hover:border-[var(--moss)] focus:border-[var(--rf-3)] focus:outline-2 focus:outline-[var(--rf-3)]" />
      </label>
      {error && <p role="alert" className="rounded-lg border border-red-800/30 bg-red-50 px-3.5 py-2.5 text-sm text-red-900">{error}</p>}
      <button type="submit" disabled={busy}
        className="w-full rounded-lg bg-[var(--rf-3)] px-4 py-3 text-base font-medium text-[var(--parch)] shadow-sm transition-colors hover:bg-[#226244] disabled:cursor-wait disabled:bg-[#5d7a69]">
        {busy ? "Signing in…" : "Sign in"}
      </button>
    </form>
  );
}
