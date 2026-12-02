import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { envFileFromArgs, loadEnvFile } from "../../scripts/load-env";

// Synthetic values only.
let dir: string;
beforeEach(() => { dir = mkdtempSync(path.join(tmpdir(), "envfile-")); });
afterEach(() => { rmSync(dir, { recursive: true, force: true }); vi.restoreAllMocks(); });
const write = (name: string, body: string, mode = 0o600) => { const p = path.join(dir, name); writeFileSync(p, body); chmodSync(p, mode); return p; };

describe("env file loading", () => {
  it("loads .env.local by default and parses comments, quotes and empty lines", () => {
    write(".env.local", "# comment\nFOO_TEST=bar\nQUOTED=\"two words\"\nSINGLE='x y'\n\nEMPTY=\n");
    const env: Record<string, string | undefined> = {};
    const r = loadEnvFile({ argv: [], env, cwd: dir });
    expect(env).toMatchObject({ FOO_TEST: "bar", QUOTED: "two words", SINGLE: "x y", EMPTY: "" });
    expect(r).toMatchObject({ file: ".env.local", loaded: 4, keptFromEnvironment: 0 });
  });
  it("explicitly supplied process environment variables take precedence, including an explicit empty value", () => {
    write(".env.local", "A_KEY=from-file\nB_KEY=from-file\nC_KEY=from-file\n");
    const env: Record<string, string | undefined> = { A_KEY: "from-shell", B_KEY: "" };
    const r = loadEnvFile({ argv: [], env, cwd: dir });
    expect(env).toMatchObject({ A_KEY: "from-shell", B_KEY: "", C_KEY: "from-file" });
    expect(r).toMatchObject({ loaded: 1, keptFromEnvironment: 2 });
  });
  it("a missing DEFAULT file is a silent no-op; a missing EXPLICIT file is an error", () => {
    expect(loadEnvFile({ argv: [], env: {}, cwd: dir })).toEqual({ file: null, loaded: 0, keptFromEnvironment: 0, warnings: [] });
    expect(() => loadEnvFile({ argv: ["--env-path=missing.env"], env: {}, cwd: dir })).toThrow(/env file not found: missing\.env/);
    expect(() => loadEnvFile({ argv: [], env: { ENV_FILE: "nope.env" }, cwd: dir })).toThrow(/env file not found/);
  });
  it("selects the file from --env-path=, --env-path <path> or ENV_FILE, in that order", () => {
    write(".env.local", "WHICH=default\n"); write("a.env", "WHICH=a\n"); write("b.env", "WHICH=b\n");
    for (const [argv, envFile, expected] of [[["--env-path=a.env"], undefined, "a"], [["--env-path", "b.env"], undefined, "b"], [[], "b.env", "b"], [["--env-path=a.env"], "b.env", "a"], [[], undefined, "default"]] as const) {
      const env: Record<string, string | undefined> = envFile ? { ENV_FILE: envFile } : {};
      loadEnvFile({ argv: [...argv], env, cwd: dir });
      expect(env.WHICH, JSON.stringify([argv, envFile])).toBe(expected);
    }
    expect(envFileFromArgs(["x", "--env-path=q.env"])).toBe("q.env");
  });
  it("refuses .env.example", () => {
    write(".env.example", "OPENAI_API_KEY=\n");
    expect(() => loadEnvFile({ argv: ["--env-path=.env.example"], env: {}, cwd: dir })).toThrow(/refusing to load \.env\.example/);
  });
  it("never prints or returns values: the result and every console stream carry counts and paths only", async () => {
    write(".env.local", "SYNTH_SECRET=sb_secret_SYNTHETICVALUE0123456789\nOTHER=value-12345\n");
    const spies = (["log", "error", "warn", "info"] as const).map((m) => vi.spyOn(console, m).mockImplementation(() => {}));
    const r = loadEnvFile({ argv: [], env: {}, cwd: dir });
    expect(JSON.stringify(r)).not.toContain("SYNTHETICVALUE");
    expect(JSON.stringify(r)).not.toContain("value-12345");
    vi.stubEnv("ENV_FILE", path.join(dir, ".env.local")); vi.resetModules();
    await import("../../scripts/env");                                      // the side-effect module scripts import first
    const printed = spies.flatMap((s) => s.mock.calls.flat()).join("\n");
    expect(printed).toMatch(/env: \d+ variable\(s\) loaded from/);
    expect(printed).not.toContain("SYNTHETICVALUE");
    expect(printed).not.toContain("value-12345");
    expect(printed).not.toContain("SYNTH_SECRET");                          // not even names
    vi.unstubAllEnvs();
    delete process.env.SYNTH_SECRET; delete process.env.OTHER;
  });
  it("warns (by path, never by content) when the file is readable by group or others", () => {
    write(".env.local", "X_PERM=1\n", 0o644);
    const r = loadEnvFile({ argv: [], env: {}, cwd: dir });
    expect(r.warnings).toEqual([expect.stringMatching(/readable by group or others; run: chmod 600 \.env\.local/)]);
    write(".env.local", "X_PERM=1\n", 0o600);
    expect(loadEnvFile({ argv: [], env: {}, cwd: dir }).warnings).toEqual([]);
  });
});
