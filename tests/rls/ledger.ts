import type { SupabaseClient } from "@supabase/supabase-js";

// The remote-safe RLS suite may run against hp-dev, so its OWN service-role client is wrapped: it can read anything, but any write to the
// SOP, citation or ingestion tables, any apply_ingestion call, and any finish_turn that carries citations throws before a request is sent.
// (The attempts the tests make as demo-a / demo-b are meant to be DENIED by the database; those use the user clients, not this one.)
export class FixtureWriteBlocked extends Error {
  constructor(what: string) { super(`blocked fixture write in a remote-safe test: ${what}`); this.name = "FixtureWriteBlocked"; }
}
export const PROTECTED_TABLES = new Set(["sop_documents", "sop_sections", "citations", "ingestion_runs"]);
const WRITES = new Set(["insert", "update", "upsert", "delete"]);

export function guardAdmin(client: SupabaseClient): SupabaseClient {
  return new Proxy(client, {
    get(target, prop) {
      if (prop === "from") {
        return (table: string) => {
          const q = target.from(table);
          if (!PROTECTED_TABLES.has(table)) return q;
          return new Proxy(q, {
            get(qt, qp) {
              if (WRITES.has(String(qp))) throw new FixtureWriteBlocked(`${String(qp)} on ${table}`);
              const v = Reflect.get(qt, qp, qt);
              return typeof v === "function" ? v.bind(qt) : v;
            },
          });
        };
      }
      if (prop === "rpc") {
        return (fn: string, args?: Record<string, unknown>, ...rest: unknown[]) => {
          if (fn === "apply_ingestion") throw new FixtureWriteBlocked("rpc apply_ingestion");
          const payload = args?.payload as { citations?: unknown[] } | undefined;
          if (fn === "finish_turn" && payload?.citations?.length) throw new FixtureWriteBlocked("rpc finish_turn with citations");
          return (target.rpc as (...a: unknown[]) => unknown)(fn, args, ...rest);
        };
      }
      const v = Reflect.get(target, prop, target);
      return typeof v === "function" ? v.bind(target) : v;
    },
  });
}
