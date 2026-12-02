// E9: project-host redaction for everything an evaluation writes. Reports and ledgers are meant to be committed; a Supabase project
// reference identifies the project, so it never appears. Hosts configured in the environment are replaced by name, and anything shaped
// like a Supabase project host is replaced as a catch-all.
const SUPABASE_HOST = /\b[a-z0-9]{10,30}\.supabase\.(?:co|in)\b/gi;
const PROJECT_REF_FIELD = /\b(project[_ -]?ref(?:erence)?\s*[:=]\s*)[a-z0-9]{10,30}\b/gi;

export function redactHosts(text: string, env: Record<string, string | undefined> = process.env): string {
  let out = text;
  const named: [string | undefined, string][] = [[env.NEXT_PUBLIC_SUPABASE_URL, "<hp-dev-host>"], [env.SUPABASE_URL, "<hp-dev-host>"], [env.PROD_SUPABASE_URL, "<hp-prod-host>"]];
  for (const [u, label] of named) {
    if (!u) continue;
    try { const h = new URL(u.trim()).host; if (h) out = out.split(h).join(label); } catch { /* not a URL */ }
  }
  for (const ref of [env.HP_DEV_PROJECT_REF, env.PROD_PROJECT_REF]) if (ref && ref.trim().length >= 10) out = out.split(ref.trim()).join("<project-ref>");
  return out.replace(SUPABASE_HOST, "<supabase-host>").replace(PROJECT_REF_FIELD, "$1<project-ref>");
}

// The environment label used in run metadata: the app environment and a fixed word, never the host.
export const environmentLabel = (appEnv: string, kind: "hp-dev" | "hp-prod" | "local") => `${appEnv} (${kind})`;
