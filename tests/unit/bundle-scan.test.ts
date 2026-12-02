import { afterEach, describe, expect, it } from "vitest";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { envNeedles, scan } from "../../scripts/bundle-scan-lib";

// Synthetic canaries only. Never real keys.
const CANARY_SB = "sb_secret_CANARYunit0123456789abcdef";
const CANARY_OAI = "sk-CANARYunit-0123456789abcdefghijklmnopqrstuv";
const dirs: string[] = [];
function fixture(files: Record<string, string>) {
  const root = mkdtempSync(path.join(tmpdir(), "bundle-scan-"));
  dirs.push(root);
  for (const [rel, body] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    writeFileSync(path.join(root, rel), body);
  }
  return { client: path.join(root, "static"), server: path.join(root, "server") };
}
afterEach(() => { while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true }); });
const needles = envNeedles({ SUPABASE_SECRET_KEY: CANARY_SB, OPENAI_API_KEY: CANARY_OAI });

describe("bundle scanner", () => {
  it("ignores the SDK's bare sb_secret_ prefix literal but reports it as informational", () => {
    const f = fixture({ "static/a.js": 'so=e=>e.startsWith("sb_publishable_")||e.startsWith("sb_secret_")' });
    const r = scan({ exactDirs: [f.server], shapeDirs: [f.client], needles });
    expect(r.hits).toEqual([]);
    expect(r.prefixLiteralFiles).toBe(1);
  });
  it("flags an exact canary value in a client file", () => {
    const f = fixture({ "static/a.js": `x="${CANARY_SB}"` });
    const r = scan({ exactDirs: [f.server], shapeDirs: [f.client], needles });
    expect(r.hits.map((h) => h.label)).toContain("SUPABASE_SECRET_KEY value");
  });
  it("flags an exact canary value in server output", () => {
    const f = fixture({ "server/a.js": `x="${CANARY_OAI}"` });
    const r = scan({ exactDirs: [f.server], shapeDirs: [f.client], needles });
    expect(r.hits.map((h) => h.label)).toContain("OPENAI_API_KEY value");
  });
  it("flags key-shaped strings in client files even when no env value is configured", () => {
    const f = fixture({ "static/a.js": `k="${CANARY_SB}"`, "static/b.js": `k="${CANARY_OAI}"` });
    const r = scan({ exactDirs: [f.server], shapeDirs: [f.client], needles: [] });
    expect(r.hits.map((h) => h.label).sort()).toEqual(["openai key shape", "supabase secret key shape"]);
  });
  it("does not put matched values in hits", () => {
    const f = fixture({ "static/a.js": `x="${CANARY_SB}"` });
    const r = scan({ exactDirs: [f.server], shapeDirs: [f.client], needles });
    expect(JSON.stringify(r.hits)).not.toContain("CANARYunit");
  });
});
