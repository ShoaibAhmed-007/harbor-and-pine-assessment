import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { parseEnv } from "node:util";

// Loads ONE env file for local scripts. Rules:
//  - Explicitly supplied process environment variables always win; a key already present is never overwritten (even if empty).
//  - The file is `--env-path=<path>` (or `--env-path <path>`), else $ENV_FILE, else `.env.local` in the repo root. A missing default
//    file is silently skipped; a missing EXPLICIT file is an error.
//  - Values are never printed or returned. Only counts and the file's relative path are reported.
//  - `.env.example` is refused (placeholders must never be loaded as real configuration).
export interface LoadEnvResult { file: string | null; loaded: number; keptFromEnvironment: number; warnings: string[] }
type Env = Record<string, string | undefined>;

export function envFileFromArgs(argv: string[]): string | null {
  for (let i = 0; i < argv.length; i++) {
    if (argv[i].startsWith("--env-path=")) return argv[i].slice("--env-path=".length) || null;
    if (argv[i] === "--env-path") return argv[i + 1] ?? null;
  }
  return null;
}

export function loadEnvFile(opts: { argv?: string[]; env?: Env; cwd?: string } = {}): LoadEnvResult {
  const argv = opts.argv ?? process.argv.slice(2);
  const env = opts.env ?? (process.env as Env);
  const cwd = opts.cwd ?? process.cwd();
  const explicit = envFileFromArgs(argv) ?? (env.ENV_FILE?.trim() ? env.ENV_FILE.trim() : null);
  const file = path.resolve(cwd, explicit ?? ".env.local");
  const shown = path.relative(cwd, file) || file;
  if (path.basename(file) === ".env.example") throw new Error("refusing to load .env.example: it holds placeholders, not configuration");
  if (!existsSync(file)) {
    if (explicit) throw new Error(`env file not found: ${shown}`);
    return { file: null, loaded: 0, keptFromEnvironment: 0, warnings: [] };
  }
  const warnings: string[] = [];
  if (process.platform !== "win32" && (statSync(file).mode & 0o077) !== 0) warnings.push(`${shown} is readable by group or others; run: chmod 600 ${shown}`);
  const parsed = parseEnv(readFileSync(file, "utf8")) as Record<string, string>;
  let loaded = 0, kept = 0;
  for (const [key, value] of Object.entries(parsed)) {
    if (key in env && env[key] !== undefined) { kept++; continue; }       // process environment takes precedence
    env[key] = value; loaded++;
  }
  return { file: shown, loaded, keptFromEnvironment: kept, warnings };
}
