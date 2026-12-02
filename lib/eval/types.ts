import type { UiAnswer } from "@/lib/shared/types";

// Shared types for the evaluation harness (SPEC v1.1 A12). No I/O.
export interface Check { name: string; ok: boolean; detail?: string }

export interface RelationshipExpectation { types: string[]; sections: string[]; allow_none: boolean }

// What one pipeline run produced for one golden case. `kind: "error"` is an infrastructure failure (never an abstention).
export interface CaseOutcome {
  kind: "answer" | "error"; answer: UiAnswer | null; errorCode: string | null;
  retrievedKeys: string[];                 // the direct top-12 of hybrid retrieval, before any fallback (A12 recall@12)
  topCosine: number | null; maxLexCov: number | null; gateFired: boolean | null;
  keptClaims: number; droppedClaims: number;   // claims surviving verification / dropped by it
  claimsAllVerified: boolean | null;       // every returned claim passed D1 to D5 (post-filter correctness)
  latencyMs: number; promptTokens: number; completionTokens: number; tier2Reason: string | null;
}
export type RunCase = (g: import("@/lib/rag/retrieval-metrics").GoldenCase, runIndex: number) => Promise<CaseOutcome>;

// "scripted" output comes from a test pipeline and is NEVER a genuine evaluation result.
export type Provenance = "real" | "scripted";
export interface RunMeta {
  provenance: Provenance; label: string; started_at: string; finished_at: string; runs: number;
  model: string | null; embedding_model: string | null; environment: string; notes: string[];
  phase?: string;                                   // baseline | iterate | final | injection | ... (absent in old and scripted runs)
  config?: Record<string, string | number | null>; // non-secret configuration the run used (thresholds, model names)
  ledger_head?: string | null;                      // ledger hash at the end of the run
  usage?: { modelCalls: number; embeddingRequests: number; tokens: number; usd: number } | null;   // application-side estimate, not billing
  incomplete?: { reason: string; notRun: string[] } | null;   // set when a hard limit stopped the run
}

export interface RunResult { outcome: CaseOutcome; checks: Check[]; pass: boolean; status: string | null }
export interface CaseSummary {
  id: string; category: string; holdout: boolean; question: string; runs: RunResult[]; passCount: number;
  pass: boolean;            // majority: passes * 2 > runs (2 of 3 for three runs)
  flaky: boolean;           // the runs did not all agree
  status: string | null;    // the most common returned status
}
