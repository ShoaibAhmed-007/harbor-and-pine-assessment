import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

// Pure scanning logic, shared by scripts/scan-bundle.ts and its unit test.
// A hit is either an exact configured secret value or a string shaped like a real key.
// The bare prefix `sb_secret_` is NOT a hit: the Supabase SDK ships that literal for its own
// key-format check. It is counted separately as informational only.
export interface Needle { label: string; value: string }
export interface Hit { file: string; label: string }

// A real key continues past the prefix; the SDK literal is followed by a quote.
export const KEY_SHAPES: { label: string; re: RegExp }[] = [
  { label: "supabase secret key shape", re: /sb_secret_[A-Za-z0-9_-]{16,}/ },
  { label: "openai key shape", re: /sk-(?:proj-)?[A-Za-z0-9_-]{32,}/ },
];

export function envNeedles(env: Record<string, string | undefined>): Needle[] {
  return ["SUPABASE_SECRET_KEY", "OPENAI_API_KEY", "CRON_SECRET", "SCAN_EXTRA_NEEDLE"]
    .map((label) => ({ label: `${label} value`, value: env[label] ?? "" }))
    .filter((n) => n.value.length > 8);
}

function* walk(dir: string): Generator<string> {
  let entries: string[];
  try { entries = readdirSync(dir); } catch { return; }
  for (const f of entries) {
    const p = path.join(dir, f);
    if (statSync(p).isDirectory()) yield* walk(p);
    else yield p;
  }
}

// exactDirs: scanned for configured values only (client and server output).
// shapeDirs: also scanned for key-shaped strings (client-delivered files must never hold a key).
export function scan(opts: { exactDirs: string[]; shapeDirs: string[]; needles: Needle[] }) {
  const hits: Hit[] = [];
  let prefixLiteralFiles = 0;
  const seen = new Set<string>();
  const check = (file: string, withShapes: boolean) => {
    const s = readFileSync(file, "utf8");
    for (const n of opts.needles) if (s.includes(n.value)) hits.push({ file, label: n.label });
    if (withShapes) for (const k of KEY_SHAPES) if (k.re.test(s)) hits.push({ file, label: k.label });
    if (!seen.has(file) && s.includes("sb_secret_")) { seen.add(file); prefixLiteralFiles++; }
  };
  for (const d of opts.shapeDirs) for (const f of walk(d)) check(f, true);
  for (const d of opts.exactDirs) for (const f of walk(d)) check(f, false);
  return { hits, prefixLiteralFiles };
}
