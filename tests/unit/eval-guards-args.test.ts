import { describe, expect, it } from "vitest";
import { parseEvalArgs } from "@/lib/eval/args";
import { checkEvalEnvironment } from "@/lib/eval/guards";

describe("checkEvalEnvironment (A10: development or eval only, never the production URL)", () => {
  const ok = { APP_ENV: "development", NEXT_PUBLIC_SUPABASE_URL: "https://devref.supabase.co", PROD_SUPABASE_URL: "https://prodref.supabase.co" };
  it("accepts development and eval against a non-production URL", () => {
    expect(checkEvalEnvironment(ok)).toEqual({ ok: true });
    expect(checkEvalEnvironment({ ...ok, APP_ENV: "eval" })).toEqual({ ok: true });
    expect(checkEvalEnvironment({ ...ok, APP_ENV: undefined })).toEqual({ ok: true });         // APP_ENV defaults to development
  });
  it("refuses production, unknown and empty environments", () => {
    for (const e of ["production", "staging", ""]) expect(checkEvalEnvironment({ ...ok, APP_ENV: e })).toMatchObject({ ok: false, reason: expect.stringContaining("APP_ENV") });
  });
  it("refuses when the Supabase URL equals the production URL (case and trailing differences included)", () => {
    for (const url of ["https://prodref.supabase.co", "https://PRODREF.supabase.co/", "https://prodref.supabase.co/rest/v1"]) {
      expect(checkEvalEnvironment({ ...ok, NEXT_PUBLIC_SUPABASE_URL: url })).toMatchObject({ ok: false, reason: expect.stringContaining("equals PROD_SUPABASE_URL") });
    }
  });
  it("fails closed when the production URL cannot be checked or a URL is invalid or missing", () => {
    expect(checkEvalEnvironment({ ...ok, PROD_SUPABASE_URL: undefined })).toMatchObject({ ok: false, reason: expect.stringContaining("cannot be checked") });
    expect(checkEvalEnvironment({ ...ok, PROD_SUPABASE_URL: "not a url" })).toMatchObject({ ok: false });
    expect(checkEvalEnvironment({ ...ok, NEXT_PUBLIC_SUPABASE_URL: undefined })).toMatchObject({ ok: false });
    expect(checkEvalEnvironment({ ...ok, NEXT_PUBLIC_SUPABASE_URL: "nope" })).toMatchObject({ ok: false });
  });
  it("never echoes URL or key values in its reasons", () => {
    const r = checkEvalEnvironment({ ...ok, NEXT_PUBLIC_SUPABASE_URL: "https://prodref.supabase.co" });
    expect(JSON.stringify(r)).not.toContain("prodref");
  });
});

describe("parseEvalArgs", () => {
  const a = (...argv: string[]) => parseEvalArgs(argv);
  it("there is NO default phase: a bare command is refused", () => expect(a()).toMatchObject({ ok: false, error: expect.stringContaining("--phase is required") }));
  it("accepts both --target <url> and --target=<url>", () => {
    expect(a("--target", "https://x.test")).toMatchObject({ ok: true, args: { target: "https://x.test" } });
    expect(a("--target=https://x.test")).toMatchObject({ ok: true, args: { target: "https://x.test" } });
    expect(a("--target")).toMatchObject({ ok: false });
  });
  it("parses phase, runs, ids, label, out and the preflight flag, and rejects bad values", () => {
    expect(a("--phase=iterate", "--runs=3", "--ids=G01,G02", "--label=hello", "--out=/tmp/x", "--preflight-only")).toMatchObject({ ok: true, args: { phase: "iterate", runs: 3, ids: ["G01", "G02"], label: "hello", out: "/tmp/x", preflightOnly: true } });
    for (const bad of [["--phase=holdout"], ["--phase=nope"], ["--phase=iterate", "--runs=0"], ["--phase=iterate", "--runs=4"], ["--phase=iterate", "--ids=G1"], ["--phase=iterate", "--bogus"], ["stray"]]) expect(a(...bad), bad.join(" ")).toMatchObject({ ok: false });
  });
  it("there is no holdout phase: only the final phase includes the holdout", () => {
    expect(a("--phase=holdout")).toMatchObject({ ok: false });
    expect(a("--phase=final")).toMatchObject({ ok: true });
  });
  it("--approved-extra applies only to the phases outside the approved schedule", () => {
    expect(a("--phase=lifecycle", "--approved-extra=lifecycle:3:9")).toMatchObject({ ok: true, args: { approvedExtra: "lifecycle:3:9" } });
    expect(a("--phase=baseline", "--approved-extra=lifecycle:3:9")).toMatchObject({ ok: false });
    expect(a("--phase=lifecycle", "--approved-extra=nonsense")).toMatchObject({ ok: false });
  });
  it("--target runs a fixed smoke set once: no phase, ids, runs, preflight flag or approval combines with it", () => {
    for (const extra of [["--ids=G01"], ["--runs=3"], ["--phase=final"], ["--preflight-only"]]) expect(a("--target=https://x.test", ...extra)).toMatchObject({ ok: false });
  });
});
