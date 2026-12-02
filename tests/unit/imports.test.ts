import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

// A10: only these paths may import the secret-key client.
const ROOT = path.resolve(__dirname, "../..");
const ALLOWED = ["lib/ingest/", "lib/chat/", "app/api/admin/", "app/api/health/", "scripts/", "lib/supabase/admin.ts"];
const files: string[] = [];
const walk = (d: string) => readdirSync(d).forEach((f) => {
  if (["node_modules", ".next", ".git", "tests"].includes(f)) return;
  const p = path.join(d, f);
  if (statSync(p).isDirectory()) walk(p);
  else if (/\.(ts|tsx|mjs|js)$/.test(f)) files.push(path.relative(ROOT, p));
});
walk(ROOT);

describe("secret-key client imports", () => {
  it("is imported only by allowed modules", () => {
    const offenders = files.filter((f) => /from\s+["'](@\/lib\/supabase\/admin|.*supabase\/admin)["']/.test(
      readFileSync(path.join(ROOT, f), "utf8")) && !ALLOWED.some((a) => f.startsWith(a)));
    expect(offenders).toEqual([]);
  });
  it("never reads SUPABASE_SECRET_KEY outside allowed modules", () => {
    const offenders = files.filter((f) => readFileSync(path.join(ROOT, f), "utf8").includes("SUPABASE_SECRET_KEY")
      && !ALLOWED.some((a) => f.startsWith(a)));
    expect(offenders).toEqual([]);
  });
  it("client components never import server modules", () => {
    const offenders = files.filter((f) => {
      const s = readFileSync(path.join(ROOT, f), "utf8");
      return /^["']use client["']/m.test(s) && /@\/lib\/(supabase\/(server|admin)|auth|ingest|chat|rag)/.test(s);
    });
    expect(offenders).toEqual([]);
  });
});
