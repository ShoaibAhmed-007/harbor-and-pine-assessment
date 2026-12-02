// A3/A6 retrieval parameters. Defaults are the SPEC's estimates until measured with real embeddings.
// RRF k = 60 is fixed inside hybrid_search (1.1-D1); there is no RRF_K variable.
export const K_VEC = 20;
export const K_FTS = 20;
export const K_OUT = 12;
export const MAX_DIRECT_CONTEXT = 12; // A6 step 6
export const MAX_EXPANDED_CONTEXT = 6; // A6 steps 5 and 6: at most 6 sections added by cross-reference expansion
export const XREF_TOP_RESULTS = 5;     // A6 step 5: expand the xrefs of the top 5 results only

export interface RetrievalConfig {
  minSim: number;          // RETRIEVAL_MIN_SIM
  abstainMaxLexCov: number; // RETRIEVAL_ABSTAIN_MAX_LEXCOV
}

export interface Tier2Config {
  bandMaxSim: number;       // TIER2_BAND_MAX_SIM (A6 step 7b)
  maxTokens: number;        // TIER2_MAX_TOKENS (A6 step 7)
}

export const TIER2_MIN_REMAINING_MS = 35_000;   // A6 step 7, A10: tier 2 runs only when at least 35 s of the deadline remain

function num(env: Record<string, string | undefined>, name: string, fallback: number): number {
  const raw = env[name];
  if (raw === undefined || raw.trim() === "") return fallback;
  const v = Number(raw);
  if (!Number.isFinite(v) || v < 0 || v > 1) throw new Error(`${name} must be a number between 0 and 1`);
  return v;
}

function posInt(env: Record<string, string | undefined>, name: string, fallback: number): number {
  const raw = env[name];
  if (raw === undefined || raw.trim() === "") return fallback;
  const v = Number(raw);
  if (!Number.isInteger(v) || v <= 0) throw new Error(`${name} must be a positive integer`);
  return v;
}

export function retrievalConfig(env: Record<string, string | undefined> = process.env): RetrievalConfig {
  return {
    minSim: num(env, "RETRIEVAL_MIN_SIM", 0.25),
    abstainMaxLexCov: num(env, "RETRIEVAL_ABSTAIN_MAX_LEXCOV", 0.5),
  };
}

export function tier2Config(env: Record<string, string | undefined> = process.env): Tier2Config {
  return { bandMaxSim: num(env, "TIER2_BAND_MAX_SIM", 0.45), maxTokens: posInt(env, "TIER2_MAX_TOKENS", 40_000) };
}
