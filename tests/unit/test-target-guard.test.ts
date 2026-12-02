import { afterEach, describe, expect, it, vi } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { assertSafeTestTarget, assertTokenIssuer, checkDatabaseTarget, checkTestTarget } from "../guard/target-guard";

// The guard that keeps RLS and integration tests away from hp-prod. Synthetic project references only.
const DEV = "devprojectref0123456", PROD = "prodprojectref012345", OTHER = "otherprojectref01234";
const devEnv = (over: Record<string, string | undefined> = {}) => ({ HP_DEV_PROJECT_REF: DEV, SUPABASE_URL: `https://${DEV}.supabase.co`,
  PROD_SUPABASE_URL: `https://${PROD}.supabase.co`, ...over });
const localEnv = (over: Record<string, string | undefined> = {}) => ({ TEST_JWT_SECRET: "synthetic-local-secret-0123456789", SUPABASE_URL: "http://127.0.0.1:54399", ...over });
const refused = (env: Record<string, string | undefined>, fragment?: RegExp) => {
  const r = checkTestTarget(env);
  expect(r.ok).toBe(false);
  if (!r.ok && fragment) expect(r.reason).toMatch(fragment);
};
afterEach(() => { vi.unstubAllEnvs(); vi.resetModules(); });

describe("accepted targets", () => {
  it("accepts the local stack on loopback hosts", () => {
    for (const u of ["http://127.0.0.1:54399", "http://localhost:54399", "http://[::1]:54399", "http://LOCALHOST:3000"]) {
      expect(checkTestTarget(localEnv({ SUPABASE_URL: u })), u).toMatchObject({ ok: true, mode: "local" });
    }
  });
  it("accepts exactly the configured hp-dev project, with production configured and different", () => {
    expect(checkTestTarget(devEnv())).toEqual({ ok: true, mode: "remote", host: `${DEV}.supabase.co` });
    expect(checkTestTarget(devEnv({ SUPABASE_URL: undefined, NEXT_PUBLIC_SUPABASE_URL: `https://${DEV}.supabase.co/` }))).toMatchObject({ ok: true });
    expect(checkTestTarget(devEnv({ SUPABASE_URL: `https://${DEV.toUpperCase()}.SUPABASE.CO` }))).toMatchObject({ ok: true });      // hostnames are case-insensitive
    expect(checkTestTarget(devEnv({ NEXT_PUBLIC_SUPABASE_URL: `https://${DEV}.supabase.co` }))).toMatchObject({ ok: true });         // both set, both hp-dev
  });
});

describe("missing or unidentifiable configuration is refused (fail closed)", () => {
  it("refuses with nothing configured and with partial configuration", () => {
    refused({}, /no Supabase URL/);
    refused({ HP_DEV_PROJECT_REF: DEV }, /no Supabase URL/);
    refused({ SUPABASE_URL: `https://${DEV}.supabase.co` }, /HP_DEV_PROJECT_REF is not set/);
    refused(devEnv({ HP_DEV_PROJECT_REF: undefined }), /HP_DEV_PROJECT_REF is not set/);
    refused(devEnv({ HP_DEV_PROJECT_REF: "  " }), /HP_DEV_PROJECT_REF is not set/);
    refused(devEnv({ HP_DEV_PROJECT_REF: "x" }), /valid project reference/);
    refused(devEnv({ HP_DEV_PROJECT_REF: "dev ref; drop" }), /valid project reference/);
    refused(devEnv({ PROD_SUPABASE_URL: undefined }), /production prohibition cannot be checked/);
    refused(devEnv({ PROD_SUPABASE_URL: "" }), /production prohibition cannot be checked/);
    refused(localEnv({ SUPABASE_URL: undefined }), /no Supabase URL/);
    refused(localEnv({ SUPABASE_URL: "" }), /no Supabase URL/);
  });
  it("refuses malformed URLs, embedded credentials and non-http schemes", () => {
    refused(devEnv({ SUPABASE_URL: "not a url" }), /not a valid URL/);
    refused(devEnv({ SUPABASE_URL: `https://user:pw@${DEV}.supabase.co` }), /credentials/);
    refused(devEnv({ SUPABASE_URL: `ftp://${DEV}.supabase.co` }), /http\(s\)/);
    refused(devEnv({ PROD_SUPABASE_URL: "garbage" }), /PROD_SUPABASE_URL is not a valid URL/);
  });
});

describe("production targets are refused, however they are written", () => {
  it("refuses APP_ENV=production on an otherwise valid target", () => {
    for (const v of ["production", "PRODUCTION", " production "]) refused(devEnv({ APP_ENV: v }), /APP_ENV is production/);
    refused(localEnv({ APP_ENV: "production" }), /APP_ENV is production/);
    expect(checkTestTarget(devEnv({ APP_ENV: "development" })).ok).toBe(true);
  });
  it("refuses a URL that is the production target (host comparison, not string comparison)", () => {
    const prod = `https://${PROD}.supabase.co`;
    refused(devEnv({ SUPABASE_URL: prod }), /production target/);
    refused(devEnv({ SUPABASE_URL: `${prod}/` }), /production target/);
    refused(devEnv({ SUPABASE_URL: `${prod}/rest/v1` }), /production target/);
    refused(devEnv({ SUPABASE_URL: prod.toUpperCase() }), /production target/);
    refused(devEnv({ SUPABASE_URL: undefined, NEXT_PUBLIC_SUPABASE_URL: prod }), /production target/);
    refused(localEnv({ SUPABASE_URL: prod, PROD_SUPABASE_URL: prod }), /production target/);                       // local mode must not rescue it
  });
  it("refuses when ANY configured URL is production, even if another is hp-dev or local", () => {
    refused(devEnv({ NEXT_PUBLIC_SUPABASE_URL: `https://${PROD}.supabase.co` }), /production target/);
    refused(localEnv({ NEXT_PUBLIC_SUPABASE_URL: `https://${PROD}.supabase.co`, PROD_SUPABASE_URL: `https://${PROD}.supabase.co` }), /production target/);
    refused(localEnv({ NEXT_PUBLIC_SUPABASE_URL: `https://${PROD}.supabase.co` }), /not a loopback/);         // refused even when production is not configured
    refused(localEnv({ NEXT_PUBLIC_SUPABASE_URL: `https://${OTHER}.supabase.co` }), /not a loopback/);
  });
  it("refuses by project reference (PROD_PROJECT_REF), including when hp-dev is mis-set to the production reference", () => {
    refused(devEnv({ PROD_PROJECT_REF: DEV }), /production project/);
    refused(devEnv({ PROD_PROJECT_REF: PROD, HP_DEV_PROJECT_REF: PROD, SUPABASE_URL: `https://${PROD}.supabase.co`, PROD_SUPABASE_URL: `https://${PROD}.supabase.co` }));
    refused(devEnv({ PROD_PROJECT_REF: DEV.toUpperCase() }), /production project/);
  });
  it("refuses a hp-dev reference that equals the production project even when the production URL is absent", () => {
    refused({ HP_DEV_PROJECT_REF: PROD, PROD_PROJECT_REF: PROD, SUPABASE_URL: `https://${PROD}.supabase.co` });
  });
});

describe("the target must equal the explicitly configured hp-dev project", () => {
  it("refuses a different project, lookalike hosts and URL tricks", () => {
    const tricks = [`https://${OTHER}.supabase.co`, `https://${DEV}.supabase.co.evil.example`, `https://evil.example/${DEV}.supabase.co`,
      `https://x.${DEV}.supabase.co`, `https://${DEV}.supabase.co@${PROD}.supabase.co`, `https://${DEV}-supabase.co`, `https://${DEV}.supabase.com`,
      `http://${DEV}.supabase.co`, `https://${DEV}.supabase.co:8443`, `https://${DEV}.supabase.co.`, `https://${DEV}.supabase.co%2e.evil.example`];
    for (const u of tricks) expect(checkTestTarget(devEnv({ SUPABASE_URL: u })).ok, u).toBe(false);
  });
  it("refuses a remote target when TEST_JWT_SECRET selects the local stack, and a local target without it", () => {
    refused({ ...devEnv(), TEST_JWT_SECRET: "x" }, /not a loopback/);
    refused({ HP_DEV_PROJECT_REF: DEV, PROD_SUPABASE_URL: `https://${PROD}.supabase.co`, SUPABASE_URL: "http://127.0.0.1:54399" }, /does not match the configured hp-dev project|must be https/);
    refused(localEnv({ SUPABASE_URL: "http://192.168.1.20:54399" }), /not a loopback/);
    refused(localEnv({ SUPABASE_URL: "http://127.0.0.1.evil.example" }), /not a loopback/);
  });
});

describe("no override exists", () => {
  it("no environment variable changes the outcome for a production target", () => {
    const prod = devEnv({ SUPABASE_URL: `https://${PROD}.supabase.co` });
    const names = ["ALLOW_PROD", "ALLOW_PRODUCTION", "FORCE", "FORCE_TESTS", "SKIP_GUARD", "BYPASS_GUARD", "TEST_OVERRIDE", "HP_ALLOW_PROD",
      "I_KNOW_WHAT_I_AM_DOING", "CI", "VITEST_ALLOW_REMOTE", "NODE_ENV", "APP_ENV_OVERRIDE", "GUARD", "UNSAFE"];
    for (const n of names) for (const v of ["1", "true", "yes", "production", "dev"]) expect(checkTestTarget({ ...prod, [n]: v }).ok, `${n}=${v}`).toBe(false);
  });
  it("the guard reads exactly the documented variables and nothing that could act as a switch", () => {
    const src = readFileSync(path.resolve(__dirname, "../guard/target-guard.ts"), "utf8");
    const read = new Set([...src.matchAll(/env\.([A-Z][A-Z0-9_]+)/g)].map((m) => m[1]));
    expect([...read].sort()).toEqual(["APP_ENV", "HP_DEV_PROJECT_REF", "PGHOST", "PGSSLMODE", "PGUSER", "PROD_PROJECT_REF", "PROD_SUPABASE_URL", "TEST_JWT_SECRET"]);
    expect(/process\.env\[|env\[[a-z`'"]/.test(src.replace(/env\[k\]/g, ""))).toBe(false);          // no dynamic lookup of arbitrary names
  });
});

describe("assertSafeTestTarget", () => {
  it("returns the mode and host, and throws a refusal that names variables but never values", () => {
    expect(assertSafeTestTarget(devEnv())).toEqual({ mode: "remote", host: `${DEV}.supabase.co` });
    let message = "";
    try { assertSafeTestTarget(devEnv({ SUPABASE_URL: `https://${PROD}.supabase.co`, SUPABASE_SECRET_KEY: "sb_secret_SYNTHETICVALUE0123456789", HP_ALLOW: "x" })); } catch (e) { message = String((e as Error).message); }
    expect(message).toMatch(/^Refusing to run RLS\/integration tests: /);
    for (const leak of [PROD, DEV, "sb_secret_SYNTHETIC", "supabase.co"]) expect(message).not.toContain(leak);
  });
  it("reads process.env by default", () => {
    vi.stubEnv("SUPABASE_URL", `https://${PROD}.supabase.co`); vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", ""); vi.stubEnv("PROD_SUPABASE_URL", `https://${PROD}.supabase.co`);
    vi.stubEnv("HP_DEV_PROJECT_REF", DEV); vi.stubEnv("TEST_JWT_SECRET", "");
    expect(() => assertSafeTestTarget()).toThrow(/Refusing to run/);
  });
});

describe("token issuer: the credentials must belong to hp-dev", () => {
  const jwt = (iss: unknown) => `h.${Buffer.from(JSON.stringify({ iss })).toString("base64url")}.s`;
  it("accepts a token issued by the hp-dev project and refuses any other issuer, missing issuer or garbage", () => {
    expect(() => assertTokenIssuer(jwt(`https://${DEV}.supabase.co/auth/v1`), DEV)).not.toThrow();
    for (const bad of [jwt(`https://${PROD}.supabase.co/auth/v1`), jwt(`https://${DEV}.supabase.co.evil.example/auth/v1`), jwt(undefined), jwt(5), "garbage", "", "a.b.c"]) {
      expect(() => assertTokenIssuer(bad, DEV), String(bad)).toThrow(/does not belong to the configured hp-dev project/);
    }
  });
});

describe("every RLS and integration entry point is covered", () => {
  it("vitest runs the production guard as a setup file for the rls, rls-local and integration projects", async () => {
    const cfg = (await import("../../vitest.config")).default as { test: { projects: { test: { name: string; setupFiles?: string[] } }[] } };
    for (const name of ["rls", "rls-local", "integration"]) {
      const p = cfg.test.projects.find((x) => x.test.name === name)!;
      expect(p.test.setupFiles, name).toContain("tests/guard/setup.ts");
    }
  });
  it("fixture-dependent projects (rls-local, integration) are LOCAL-ONLY; the fixture-independent rls project is not", async () => {
    const cfg = (await import("../../vitest.config")).default as { test: { projects: { test: { name: string; setupFiles?: string[]; include: string[] } }[] } };
    const by = (n: string) => cfg.test.projects.find((x) => x.test.name === n)!.test;
    expect(by("rls-local").setupFiles).toContain("tests/guard/local-only.ts");
    expect(by("integration").setupFiles).toContain("tests/guard/local-only.ts");
    expect(by("rls").setupFiles).not.toContain("tests/guard/local-only.ts");
    expect(by("rls").include).toEqual(["tests/rls/**/*.test.ts"]);
    expect(by("rls-local").include).toEqual(["tests/rls-local/**/*.test.ts"]);
  });
  it("every test file in tests/rls, tests/rls-local and tests/integration also calls clients() (which calls the guard)", () => {
    const files = ["rls", "rls-local", "integration"].flatMap((d) => readdirSync(path.resolve(__dirname, "..", d)).filter((f) => f.endsWith(".test.ts")).map((f) => path.join(d, f)));
    expect(files.length).toBeGreaterThanOrEqual(7);
    const missing = files.filter((f) => !/\bclients\(\)/.test(readFileSync(path.resolve(__dirname, "..", f), "utf8")));
    expect(missing).toEqual([]);
  });
  it("clients() refuses a production target before creating any client or touching the network", async () => {
    vi.stubEnv("SUPABASE_URL", `https://${PROD}.supabase.co`); vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", ""); vi.stubEnv("PROD_SUPABASE_URL", `https://${PROD}.supabase.co`);
    vi.stubEnv("HP_DEV_PROJECT_REF", DEV); vi.stubEnv("TEST_JWT_SECRET", "");
    const fetchSpy = vi.fn(); vi.stubGlobal("fetch", fetchSpy);
    const { clients } = await import("../rls/helpers");
    await expect(clients()).rejects.toThrow(/Refusing to run/);
    expect(fetchSpy).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });
  it("the local-only setup file refuses a correctly identified hp-dev target (fixtures must never reach a remote project)", async () => {
    vi.stubEnv("SUPABASE_URL", `https://${DEV}.supabase.co`); vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", ""); vi.stubEnv("PROD_SUPABASE_URL", `https://${PROD}.supabase.co`);
    vi.stubEnv("HP_DEV_PROJECT_REF", DEV); vi.stubEnv("TEST_JWT_SECRET", "");
    await expect(import("../guard/setup")).resolves.toBeTruthy();                      // the production guard accepts hp-dev ...
    vi.resetModules();
    await expect(import("../guard/local-only")).rejects.toThrow(/LOCAL-STACK ONLY/);   // ... and the local-only guard still refuses it
    vi.resetModules();
    vi.stubEnv("SUPABASE_URL", "http://127.0.0.1:54399"); vi.stubEnv("TEST_JWT_SECRET", "synthetic-local-secret-0123456789");
    vi.stubEnv("HP_DEV_PROJECT_REF", ""); vi.stubEnv("PROD_SUPABASE_URL", "");
    await expect(import("../guard/local-only")).resolves.toBeTruthy();                  // the local stack is accepted
  });
  it("the setup file throws under a production or unidentified target, so no test file in those projects can start", async () => {
    vi.stubEnv("SUPABASE_URL", `https://${PROD}.supabase.co`); vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", ""); vi.stubEnv("PROD_SUPABASE_URL", `https://${PROD}.supabase.co`);
    vi.stubEnv("HP_DEV_PROJECT_REF", DEV); vi.stubEnv("TEST_JWT_SECRET", "");
    await expect(import("../guard/setup")).rejects.toThrow(/Refusing to run/);
    vi.resetModules();
    vi.stubEnv("SUPABASE_URL", ""); vi.stubEnv("HP_DEV_PROJECT_REF", "");
    await expect(import("../guard/setup")).rejects.toThrow(/Refusing to run/);
  });
});

describe("database identity for psql operations (migrations)", () => {
  const direct = (over: Record<string, string | undefined> = {}) => devEnv({ PGHOST: `db.${DEV}.supabase.co`, PGUSER: "postgres", PGSSLMODE: "require", ...over });
  const pooled = (over: Record<string, string | undefined> = {}) => devEnv({ PGHOST: "aws-0-us-east-1.pooler.supabase.com", PGUSER: `postgres.${DEV}`, PGSSLMODE: "require", ...over });
  const dbRefused = (env: Record<string, string | undefined>, re: RegExp) => { const r = checkDatabaseTarget(env); expect(r.ok).toBe(false); if (!r.ok) expect(r.reason).toMatch(re); };
  it("accepts the direct and pooled hosts of exactly the configured hp-dev project", () => {
    expect(checkDatabaseTarget(direct())).toMatchObject({ ok: true, mode: "remote", host: `db.${DEV}.supabase.co` });
    expect(checkDatabaseTarget(pooled())).toMatchObject({ ok: true, mode: "remote" });
    expect(checkDatabaseTarget({ ...localEnv(), PGHOST: "127.0.0.1" })).toMatchObject({ ok: true, mode: "local" });
  });
  it("refuses a missing host, a production host or user, another project, lookalikes and weak TLS", () => {
    dbRefused(devEnv(), /PGHOST is not set/);
    dbRefused(direct({ PGHOST: `db.${PROD}.supabase.co` }), /production project reference/);
    dbRefused(pooled({ PGUSER: `postgres.${PROD}` }), /production project reference/);
    dbRefused(direct({ PGHOST: `db.${OTHER}.supabase.co` }), /do not identify the configured hp-dev project/);
    dbRefused(pooled({ PGUSER: "postgres" }), /do not identify/);
    dbRefused(pooled({ PGUSER: `postgres.${OTHER}` }), /do not identify/);
    dbRefused(direct({ PGHOST: `db.${DEV}.supabase.co.evil.example` }), /do not identify/);
    dbRefused(direct({ PGHOST: "pooler.supabase.com.evil.example", PGUSER: `postgres.${DEV}` }), /do not identify/);
    dbRefused({ ...localEnv(), PGHOST: "db.example.test" }, /not a loopback/);
  });
  it("requires an explicit secure TLS mode: only require, verify-ca and verify-full are accepted (remote, direct and pooled)", () => {
    for (const mode of ["require", "verify-ca", "verify-full"]) {
      expect(checkDatabaseTarget(direct({ PGSSLMODE: mode })), `direct ${mode}`).toMatchObject({ ok: true, mode: "remote" });
      expect(checkDatabaseTarget(pooled({ PGSSLMODE: mode })), `pooled ${mode}`).toMatchObject({ ok: true, mode: "remote" });
    }
  });
  it("refuses a missing, empty, whitespace, weak, unrecognized or differently-cased TLS mode", () => {
    const weak = [undefined, "", " ", "disable", "allow", "prefer", "verify", "REQUIRE", "Require", "VERIFY-FULL", " require", "require ", "require\n", "true", "1", "tls", "ssl", "sslmode=require", "require;disable", "SECRET-VALUE-123"];
    for (const mode of weak) {
      for (const env of [direct({ PGSSLMODE: mode }), pooled({ PGSSLMODE: mode })]) {
        const r = checkDatabaseTarget(env);
        expect(r.ok, JSON.stringify(mode)).toBe(false);
        if (!r.ok) expect(r.reason).toBe("PGSSLMODE must be set explicitly to require, verify-ca or verify-full");
      }
    }
    const absent = devEnv({ PGHOST: `db.${DEV}.supabase.co`, PGUSER: "postgres" });            // PGSSLMODE key not present at all
    expect("PGSSLMODE" in absent).toBe(false);
    expect(checkDatabaseTarget(absent).ok).toBe(false);
  });
  it("the TLS rule does not weaken any other rule: every other refusal still applies with a secure mode", () => {
    dbRefused(direct({ PGHOST: `db.${PROD}.supabase.co` }), /production project reference/);
    dbRefused(pooled({ PGUSER: `postgres.${PROD}` }), /production project reference/);
    dbRefused(direct({ PGHOST: `db.${OTHER}.supabase.co` }), /do not identify/);
    dbRefused({ ...direct(), SUPABASE_URL: `https://${PROD}.supabase.co` }, /production target/);
    dbRefused({ ...direct(), APP_ENV: "production" }, /APP_ENV is production/);
  });
  it("the loopback local stack is exempt from the TLS requirement (it is not a remote service)", () => {
    expect(checkDatabaseTarget({ ...localEnv(), PGHOST: "127.0.0.1" })).toMatchObject({ ok: true, mode: "local" });
    expect(checkDatabaseTarget({ ...localEnv(), PGHOST: "127.0.0.1", PGSSLMODE: "disable" }).ok).toBe(true);
  });
  it("never reveals the SSL value, passwords, connection strings or hosts in any result", () => {
    const secrets = ["SYNTHETIC-PGPASSWORD-0123456789", "postgresql://user:SYNTHETIC-URL-PASSWORD@host/db", "sb_secret_SYNTHETICKEY0123456789"];
    const cases = [direct({ PGSSLMODE: "SECRET-VALUE-123" }), pooled({ PGSSLMODE: undefined }), direct({ PGSSLMODE: "disable" }), direct({ PGHOST: `db.${PROD}.supabase.co` }), direct()];
    for (const c of cases) {
      const r = checkDatabaseTarget({ ...c, PGPASSWORD: secrets[0], DATABASE_URL: secrets[1], SUPABASE_SECRET_KEY: secrets[2] });
      const text = JSON.stringify(r);
      for (const s of secrets) expect(text).not.toContain(s);
      if (!r.ok) for (const leak of ["SECRET-VALUE-123", PROD, DEV]) expect(r.reason).not.toContain(leak);
    }
  });
  it("is only as permissive as the API guard: any API refusal is a database refusal", () => {
    dbRefused({ ...direct(), SUPABASE_URL: `https://${PROD}.supabase.co` }, /production target/);
    dbRefused({ ...direct(), APP_ENV: "production" }, /APP_ENV is production/);
    dbRefused({ ...direct(), HP_DEV_PROJECT_REF: undefined }, /HP_DEV_PROJECT_REF is not set/);
    dbRefused({ ...direct(), PROD_SUPABASE_URL: undefined }, /cannot be checked/);
  });
});
