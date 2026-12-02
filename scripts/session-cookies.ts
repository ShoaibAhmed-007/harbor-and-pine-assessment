import { createServerClient } from "@supabase/ssr";

// Signs in with the PUBLISHABLE key and returns the Cookie header the app expects, produced by the same @supabase/ssr code the app
// uses (so names, encoding and chunking are exactly right). Nothing is persisted or printed; the caller must not log the result.
export async function signInForCookieHeader(o: { url: string; publishableKey: string; email: string; password: string }): Promise<string> {
  const jar = new Map<string, string>();
  const client = createServerClient(o.url, o.publishableKey, {
    cookies: { getAll: () => [...jar].map(([name, value]) => ({ name, value })), setAll: (cs) => { for (const { name, value } of cs) jar.set(name, value); } },
  });
  const { error } = await client.auth.signInWithPassword({ email: o.email, password: o.password });
  if (error) throw new Error("sign-in failed");                          // never echo the provider's message
  if (!jar.size) throw new Error("sign-in produced no session cookies");
  return [...jar].map(([n, v]) => `${n}=${v}`).join("; ");
}
