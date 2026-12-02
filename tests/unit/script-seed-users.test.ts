import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { defaultCredentialsPath, seedUsers, type SeedAdmin, type SeedOptions } from "../../scripts/seed-users-lib";

// A fake admin API. No service is contacted and no password below is real.
let dir: string, repo: string;
beforeEach(() => { dir = mkdtempSync(path.join(tmpdir(), "seed-")); repo = path.join(dir, "repo"); });
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function fakeAdmin(existing: { id: string; email: string }[] = []) {
  const calls: { op: string; arg: unknown }[] = [];
  const admin: SeedAdmin = {
    auth: { admin: {
      listUsers: async () => ({ data: { users: existing }, error: null }),
      createUser: async (o) => { calls.push({ op: "create", arg: o.email }); return { data: { user: { id: `id-${o.email}` } }, error: null }; },
      updateUserById: async (id) => { calls.push({ op: "rotate", arg: id }); return { error: null }; },
    } },
    from: () => ({ update: (v) => ({ eq: async (_c, id) => { calls.push({ op: "role", arg: [id, v.role] }); return { error: null }; } }) }),
  };
  return { admin, calls };
}
const opts = (over: Partial<SeedOptions> = {}): SeedOptions => ({ rotate: false, env: "development", repoRoot: repo, credentialsFile: path.join(dir, "creds", "out.txt"),
  emails: { admin: "admin@example.test", demoA: "demo-a@example.test", demoB: "demo-b@example.test", eval: "eval@example.test" }, ...over });
const logs = () => { const lines: string[] = []; return { lines, io: { log: (l: string) => lines.push(l) } }; };

describe("seed-users never prints passwords", () => {
  it("writes generated passwords to a private file (0600, directory 0700) and prints only paths and emails", async () => {
    const { admin } = fakeAdmin(); const { lines, io } = logs();
    const r = await seedUsers(admin, opts(), io);
    const text = readFileSync(r.credentialsFile!, "utf8");
    const passwords = text.split("\n").filter((l) => l.includes("@")).map((l) => l.split("\t")[1]);
    expect(passwords).toHaveLength(4);
    for (const p of passwords) { expect(p.length).toBeGreaterThanOrEqual(24); expect(lines.join("\n")).not.toContain(p); }
    expect(statSync(r.credentialsFile!).mode & 0o777).toBe(0o600);
    expect(statSync(path.dirname(r.credentialsFile!)).mode & 0o777).toBe(0o700);
    expect(lines.join("\n")).toContain("not printed");
    expect(new Set(passwords).size).toBe(4);                                         // distinct per account
  });
  it("sets roles with the admin client only: admin for the admin account, user for the rest", async () => {
    const { admin, calls } = fakeAdmin();
    await seedUsers(admin, opts(), logs().io);
    expect(calls.filter((c) => c.op === "role").map((c) => (c.arg as string[])[1])).toEqual(["admin", "user", "user", "user"]);
  });
  it("does not create the eval user in production", async () => {
    const { admin, calls } = fakeAdmin();
    const r = await seedUsers(admin, opts({ env: "production", emails: { admin: "a@x.test", demoA: "b@x.test", demoB: "c@x.test" } }), logs().io);
    expect(r.created).toEqual(["a@x.test", "b@x.test", "c@x.test"]);
    expect(calls.filter((c) => c.op === "create")).toHaveLength(3);
  });
  it("leaves existing users' passwords alone (no new password, nothing written) unless --rotate", async () => {
    const existing = ["admin", "demo-a", "demo-b", "eval"].map((n) => ({ id: `u-${n}`, email: `${n}@example.test` }));
    const { admin, calls } = fakeAdmin(existing); const { lines, io } = logs();
    const r = await seedUsers(admin, opts(), io);
    expect(r).toMatchObject({ created: [], rotated: [], credentialsFile: null });
    expect(r.unchanged).toHaveLength(4);
    expect(calls.some((c) => c.op === "create" || c.op === "rotate")).toBe(false);
    expect(existsSync(path.join(dir, "creds"))).toBe(false);
    expect(lines.join("\n")).toContain("no passwords were generated");
    const rot = await seedUsers(fakeAdmin(existing).admin, opts({ rotate: true }), logs().io);
    expect(rot.rotated).toHaveLength(4);
    expect(readFileSync(rot.credentialsFile!, "utf8")).toMatch(/demo-a@example\.test\t\S{24,}/);
  });
  it("matches existing accounts case-insensitively and normalizes emails", async () => {
    const { admin, calls } = fakeAdmin([{ id: "u1", email: "Demo-A@Example.Test" }]);
    const r = await seedUsers(admin, opts({ emails: { admin: "ADMIN@example.test", demoA: " demo-a@example.test ", demoB: "demo-b@example.test", eval: "eval@example.test" } }), logs().io);
    expect(r.unchanged).toEqual(["demo-a@example.test"]);
    expect(calls.filter((c) => c.op === "create").map((c) => c.arg)).toContain("admin@example.test");
  });
});

describe("seed-users refuses unsafe situations before changing anything", () => {
  it("refuses a credentials file inside the repository", async () => {
    for (const f of [path.join(repo, "creds.txt"), path.join(repo, "sub", "x.txt"), repo, path.join(repo, "..", "repo", "y.txt")]) {
      const { admin, calls } = fakeAdmin();
      await expect(seedUsers(admin, opts({ credentialsFile: f }), logs().io), f).rejects.toThrow(/inside the repository/);
      expect(calls).toEqual([]);
    }
  });
  it("refuses to overwrite an existing credentials file", async () => {
    const { admin } = fakeAdmin();
    const first = await seedUsers(admin, opts(), logs().io);
    const { admin: a2, calls } = fakeAdmin();
    await expect(seedUsers(a2, opts({ credentialsFile: first.credentialsFile }), logs().io)).rejects.toThrow(/already exists/);
    expect(calls).toEqual([]);
  });
  it("validates every email before creating any user", async () => {
    const { admin, calls } = fakeAdmin();
    await expect(seedUsers(admin, opts({ emails: { admin: "a@x.test", demoA: "b@x.test" } }), logs().io)).rejects.toThrow(/missing SEED_DEMO_B_EMAIL/);
    await expect(seedUsers(admin, opts({ emails: { admin: "a@x.test", demoA: "  ", demoB: "c@x.test", eval: "e@x.test" } }), logs().io)).rejects.toThrow(/missing SEED_DEMO_A_EMAIL/);
    expect(calls).toEqual([]);
  });
  it("error messages never echo provider text", async () => {
    const admin = fakeAdmin().admin;
    admin.auth.admin.createUser = async () => ({ data: { user: { id: "" } }, error: { message: "SECRET-PROVIDER-DETAIL password policy" } });
    const err = await seedUsers(admin, opts(), logs().io).catch((e: Error) => e);
    expect((err as Error).message).toBe("creating admin@example.test failed");
  });
  it("the default credentials location is outside the repository and per-environment", () => {
    const p = defaultCredentialsPath("production", "/home/someone", new Date("2026-12-01T10:00:00Z"));
    expect(p).toBe("/home/someone/.hp-seed-credentials/production-2026-12-01T10-00-00-000Z.txt");
  });
});

describe("--only: exactly the named accounts and nothing else", () => {
  const two = (over: Partial<SeedOptions> = {}) => opts({ only: ["demo-a", "demo-b"], emails: { demoA: "test1@example.test", demoB: "test2@example.test" }, ...over });
  it("creates exactly the two named accounts, with role user only, and requires no other email", async () => {
    const { admin, calls } = fakeAdmin(); const { lines, io } = logs();
    const r = await seedUsers(admin, two(), io);
    expect(r.created).toEqual(["test1@example.test", "test2@example.test"]);
    expect(calls.filter((c) => c.op === "create").map((c) => c.arg)).toEqual(["test1@example.test", "test2@example.test"]);
    expect(calls.filter((c) => c.op === "role").map((c) => (c.arg as string[])[1])).toEqual(["user", "user"]);      // never admin
    expect(calls.some((c) => c.op === "rotate")).toBe(false);
    const file = readFileSync(r.credentialsFile!, "utf8");
    expect(file.split("\n").filter((l) => l.includes("@"))).toHaveLength(2);
    for (const l of lines) expect(l).not.toMatch(/\t\S{24,}/);
    expect(statSync(r.credentialsFile!).mode & 0o777).toBe(0o600);
  });
  it("stops BEFORE creating anything if either named account already exists, and never resets or modifies it", async () => {
    for (const existing of [[{ id: "u1", email: "test1@example.test" }], [{ id: "u2", email: "TEST2@example.test" }]]) {
      const { admin, calls } = fakeAdmin(existing);
      await expect(seedUsers(admin, two(), logs().io)).rejects.toThrow(/already exists; refusing to reset or modify it/);
      expect(calls).toEqual([]);                                                       // no create, no password change, no role write
    }
    expect(existsSync(path.join(dir, "creds"))).toBe(false);
  });
  it("an unrelated existing account (such as an admin) is not touched and does not block the two requested ones", async () => {
    const { admin, calls } = fakeAdmin([{ id: "someone", email: "admin@example.test" }]);
    const r = await seedUsers(admin, two(), logs().io);
    expect(r.created).toHaveLength(2);
    expect(calls.some((c) => c.op === "role" && (c.arg as string[])[0] === "someone")).toBe(false);
  });
  it("validates the selection and both addresses before creating either user", async () => {
    const bad: [Partial<SeedOptions>, RegExp][] = [
      [{ only: [] }, /at least one account/], [{ only: ["demo-a", "demo-a"] }, /twice/], [{ only: ["root" as never] }, /unknown account/],
      [{ rotate: true }, /cannot be combined with --rotate/], [{ emails: { demoA: "test1@example.test" } }, /missing SEED_DEMO_B_EMAIL/],
      [{ emails: { demoA: "not-an-email", demoB: "test2@example.test" } }, /SEED_DEMO_A_EMAIL is not a valid email/], [{ emails: { demoA: "a b@example.test", demoB: "test2@example.test" } }, /not a valid email/],
      [{ emails: { demoA: "test1@example.test", demoB: " TEST1@example.test " } }, /share one email/], [{ env: "production", only: ["eval"] }, /not seeded in this environment/],
    ];
    for (const [over, re] of bad) {
      const { admin, calls } = fakeAdmin();
      await expect(seedUsers(admin, two(over), logs().io), JSON.stringify(over)).rejects.toThrow(re);
      expect(calls, JSON.stringify(over)).toEqual([]);
    }
  });
  it("still refuses a credentials file inside the repo or one that exists, with --only", async () => {
    const { admin, calls } = fakeAdmin();
    await expect(seedUsers(admin, two({ credentialsFile: path.join(repo, "c.txt") }), logs().io)).rejects.toThrow(/inside the repository/);
    const first = await seedUsers(fakeAdmin().admin, two(), logs().io);
    await expect(seedUsers(fakeAdmin().admin, two({ credentialsFile: first.credentialsFile }), logs().io)).rejects.toThrow(/already exists; refusing to overwrite/);
    expect(calls).toEqual([]);
  });
  it("without --only the behaviour is unchanged (four accounts, existing ones left alone)", async () => {
    const { admin } = fakeAdmin([{ id: "u", email: "admin@example.test" }]);
    const r = await seedUsers(admin, opts(), logs().io);
    expect(r.unchanged).toEqual(["admin@example.test"]);
    expect(r.created).toHaveLength(3);
  });
});
