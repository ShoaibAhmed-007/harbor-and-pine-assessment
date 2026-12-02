import { ALL_PHASES, type Phase } from "./plan";

// Command line for eval/run.ts:
//   npm run eval -- --phase=baseline|iterate|final|injection [--runs=N] [--ids=G01,G02] [--label=text] [--out=dir] [--preflight-only]
//   npm run eval -- --phase=lifecycle|rewrite-smoke --approved-extra=<phase>:<runs>:<calls>      (outside the approved schedule)
//   npm run eval -- --target <url>      (black box against a deployed app)
// There is NO default phase: a bare `npm run eval` is refused. There is no flag that changes the ledger, the holdout rule or a limit.
export interface EvalArgs {
  target: string | null; phase: Phase | null; runs: number | null; ids: string[] | null; label: string | null; out: string | null;
  preflightOnly: boolean; approvedExtra: string | null;
}
export function parseEvalArgs(argv: string[]): { ok: true; args: EvalArgs } | { ok: false; error: string } {
  const a: EvalArgs = { target: null, phase: null, runs: null, ids: null, label: null, out: null, preflightOnly: false, approvedExtra: null };
  for (let i = 0; i < argv.length; i++) {
    const t = argv[i];
    const [flag, inline] = t.startsWith("--") && t.includes("=") ? [t.slice(0, t.indexOf("=")), t.slice(t.indexOf("=") + 1)] : [t, undefined];
    const value = () => { if (inline !== undefined) return inline; const n = argv[i + 1]; if (n === undefined || n.startsWith("--")) return null; i++; return n; };
    if (flag === "--target") { const v = value(); if (!v) return { ok: false, error: "--target needs a URL" }; a.target = v; }
    else if (flag === "--phase") { const v = value(); if (!v || !(ALL_PHASES as readonly string[]).includes(v)) return { ok: false, error: `--phase must be one of ${ALL_PHASES.join(", ")}` }; a.phase = v as Phase; }
    else if (flag === "--runs") { const v = Number(value()); if (!Number.isInteger(v) || v < 1 || v > 3) return { ok: false, error: "--runs must be an integer from 1 to 3" }; a.runs = v; }
    else if (flag === "--ids") { const v = value(); if (!v || !/^G\d{2}(,G\d{2})*$/.test(v)) return { ok: false, error: "--ids must look like G01,G02" }; a.ids = v.split(","); }
    else if (flag === "--label") { const v = value(); if (!v) return { ok: false, error: "--label needs text" }; a.label = v; }
    else if (flag === "--out") { const v = value(); if (!v) return { ok: false, error: "--out needs a directory" }; a.out = v; }
    else if (flag === "--approved-extra") { const v = value(); if (!v || !/^[a-z-]+:\d+:\d+$/.test(v)) return { ok: false, error: "--approved-extra must look like lifecycle:3:9" }; a.approvedExtra = v; }
    else if (flag === "--preflight-only") a.preflightOnly = true;
    else return { ok: false, error: `unknown argument ${t}` };
  }
  if (a.target && (a.phase || a.ids || a.runs !== null || a.preflightOnly || a.approvedExtra)) return { ok: false, error: "--target mode runs a fixed smoke set once; --phase, --ids, --runs, --preflight-only and --approved-extra do not apply" };
  if (!a.target && !a.phase) return { ok: false, error: "--phase is required (baseline, iterate, final, injection); there is no default phase" };
  if (a.approvedExtra && !(a.phase === "lifecycle" || a.phase === "rewrite-smoke")) return { ok: false, error: "--approved-extra applies only to the lifecycle and rewrite-smoke phases" };
  return { ok: true, args: a };
}
