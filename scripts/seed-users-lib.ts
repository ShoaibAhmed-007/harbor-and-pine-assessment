import { randomBytes } from "node:crypto";
import { closeSync, existsSync, mkdirSync, openSync, writeSync } from "node:fs";
import os from "node:os";
import path from "node:path";

// A10 seeding. Generated passwords are NEVER written to stdout or logs: they go to a private file (mode 0600, created exclusively,
// outside the repository). The operator then shares them through a private channel and rotates them after the review.
export interface SeedAdmin {
  auth: { admin: {
    listUsers(o: { perPage: number }): Promise<{ data: { users: { id: string; email?: string | null }[] }; error: { message: string } | null }>;
    createUser(o: { email: string; password: string; email_confirm: boolean }): Promise<{ data: { user: { id: string } }; error: { message: string } | null }>;
    updateUserById(id: string, o: { password: string }): Promise<{ error: { message: string } | null }>;
  } };
  from(t: "profiles"): { update(v: { role: string }): { eq(c: string, v: string): PromiseLike<{ error: { message: string } | null }> } };
}
export const ACCOUNT_KEYS = ["admin", "demo-a", "demo-b", "eval"] as const;
export type AccountKey = (typeof ACCOUNT_KEYS)[number];
export interface SeedOptions {
  rotate: boolean; env: "development" | "eval" | "production"; repoRoot: string;
  // Create ONLY these accounts. Anything not named is not required, not validated and not touched. When set, an account that already exists
  // is an error raised before anything is created (nothing is reset or modified), and --rotate is refused.
  only?: readonly AccountKey[] | null;
  credentialsFile: string | null;                                   // null: default private location
  emails: { admin?: string; demoA?: string; demoB?: string; eval?: string };
}
export interface SeedIO { log(line: string): void }
export interface SeedResult { created: string[]; rotated: string[]; unchanged: string[]; credentialsFile: string | null }

export const defaultCredentialsPath = (env: string, home = os.homedir(), now = new Date()) =>
  path.join(home, ".hp-seed-credentials", `${env}-${now.toISOString().replace(/[:.]/g, "-")}.txt`);

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const isInside = (child: string, parent: string) => { const r = path.relative(parent, child); return r === "" || (!r.startsWith("..") && !path.isAbsolute(r)); };

export async function seedUsers(admin: SeedAdmin, o: SeedOptions, io: SeedIO): Promise<SeedResult> {
  const all = [
    { key: "admin" as const, email: o.emails.admin, label: "SEED_ADMIN_EMAIL", role: "admin" },
    { key: "demo-a" as const, email: o.emails.demoA, label: "SEED_DEMO_A_EMAIL", role: "user" },
    { key: "demo-b" as const, email: o.emails.demoB, label: "SEED_DEMO_B_EMAIL", role: "user" },
    ...(o.env === "production" ? [] : [{ key: "eval" as const, email: o.emails.eval, label: "SEED_EVAL_EMAIL", role: "user" }]),   // no eval user in production
  ];
  let wanted = all;
  if (o.only) {
    if (o.rotate) throw new Error("--only cannot be combined with --rotate");
    if (!o.only.length) throw new Error("--only needs at least one account");
    for (const k of o.only) if (!(ACCOUNT_KEYS as readonly string[]).includes(k)) throw new Error(`unknown account in --only: ${String(k).slice(0, 20)}`);
    if (new Set(o.only).size !== o.only.length) throw new Error("--only names an account twice");
    for (const k of o.only) if (!all.some((w) => w.key === k)) throw new Error(`account ${k} is not seeded in this environment`);
    wanted = all.filter((w) => o.only!.includes(w.key));
  }
  // Validate everything BEFORE creating anything, so a missing or malformed variable cannot leave a half-seeded project.
  for (const w of wanted) {
    if (!w.email?.trim()) throw new Error(`missing ${w.label}`);
    if (!EMAIL.test(w.email.trim())) throw new Error(`${w.label} is not a valid email address`);
  }
  const lowered = wanted.map((w) => w.email!.trim().toLowerCase());
  if (new Set(lowered).size !== lowered.length) throw new Error("two requested accounts share one email address");
  const credFile = path.resolve(o.credentialsFile ?? defaultCredentialsPath(o.env));
  if (isInside(credFile, path.resolve(o.repoRoot))) throw new Error("refusing to write credentials inside the repository");
  if (existsSync(credFile)) throw new Error("credentials file already exists; refusing to overwrite it");

  const { data: list, error: le } = await admin.auth.admin.listUsers({ perPage: 1000 });
  if (le) throw new Error("listing users failed");
  if (o.only) {
    for (const w of wanted) {
      const email = w.email!.trim().toLowerCase();
      if (list.users.some((u) => u.email?.toLowerCase() === email)) throw new Error(`an account for ${email} already exists; refusing to reset or modify it`);
    }
  }
  const issued: { email: string; password: string }[] = [];
  const result: SeedResult = { created: [], rotated: [], unchanged: [], credentialsFile: null };
  for (const w of wanted) {
    const email = w.email!.trim().toLowerCase();
    const existing = list.users.find((u) => u.email?.toLowerCase() === email);
    let id = existing?.id;
    if (!existing) {
      const password = randomBytes(18).toString("base64url");
      const { data, error } = await admin.auth.admin.createUser({ email, password, email_confirm: true });
      if (error) throw new Error(`creating ${email} failed`);
      id = data.user.id; issued.push({ email, password }); result.created.push(email);
    } else if (o.rotate) {
      const password = randomBytes(18).toString("base64url");
      const { error } = await admin.auth.admin.updateUserById(existing.id, { password });
      if (error) throw new Error(`rotating ${email} failed`);
      issued.push({ email, password }); result.rotated.push(email);
    } else result.unchanged.push(email);
    // The role is set only here, with the secret key. The trigger always creates role 'user'.
    const { error: re } = await admin.from("profiles").update({ role: w.role }).eq("id", id!);
    if (re) throw new Error(`setting the role for ${email} failed`);
    io.log(`${w.role.padEnd(5)} ${email} ${result.created.includes(email) ? "(created)" : result.rotated.includes(email) ? "(password rotated)" : "(unchanged)"}`);
  }
  if (issued.length) {
    mkdirSync(path.dirname(credFile), { recursive: true, mode: 0o700 });
    const fd = openSync(credFile, "wx", 0o600);                                  // exclusive create, owner-only
    try { writeSync(fd, `# ${o.env} credentials, generated ${new Date().toISOString()}. Share privately, then delete this file.\n` + issued.map((i) => `${i.email}\t${i.password}`).join("\n") + "\n"); }
    finally { closeSync(fd); }
    result.credentialsFile = credFile;
    io.log(`${issued.length} password(s) written to ${credFile} (mode 600). They are not printed.`);
  } else io.log("no passwords were generated");
  return result;
}
