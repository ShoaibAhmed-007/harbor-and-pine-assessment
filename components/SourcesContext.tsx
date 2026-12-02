"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { api } from "@/lib/ui/api";
import type { SourceInfo } from "@/lib/shared/types";

// Caches /api/sources results by section id. "missing" means the server did not return that id (RLS hides it or it does not
// exist): the UI says so and never invents metadata.
export type SourceEntry = { status: "loading" } | { status: "ready"; info: SourceInfo } | { status: "missing" } | { status: "error" };
// Cached per (property scope, section id): the same section can be shown unfiltered in one answer and scoped in another.
interface Ctx { get(id: string, property?: string): SourceEntry | undefined; request(ids: string[], property?: string): void }
const SourcesCtx = createContext<Ctx>({ get: () => undefined, request: () => {} });

// A module-level default keeps `fetcher` referentially stable (it is a dependency of `request`).
const defaultFetcher = (ids: string[], property?: string) => api.getSources(ids, undefined, property);

export function SourcesProvider({ children, fetcher = defaultFetcher }: { children: ReactNode; fetcher?: (ids: string[], property?: string) => Promise<SourceInfo[]> }) {
  const [cache, setCache] = useState<Map<string, SourceEntry>>(new Map());
  const inflight = useRef(new Set<string>());
  const cacheRef = useRef(cache);
  useEffect(() => { cacheRef.current = cache; }, [cache]);

  const request = useCallback((ids: string[], property?: string) => {
    const sc = property && property !== "all" ? property : "all";
    const k = (id: string) => `${sc}|${id}`;
    const wanted = [...new Set(ids)].filter((id) => !inflight.current.has(k(id)) && cacheRef.current.get(k(id))?.status !== "ready"
      && cacheRef.current.get(k(id))?.status !== "missing");
    if (!wanted.length) return;
    wanted.forEach((id) => inflight.current.add(k(id)));
    setCache((c) => { const n = new Map(c); wanted.forEach((id) => n.set(k(id), { status: "loading" })); return n; });
    (async () => {
      for (let i = 0; i < wanted.length; i += 50) {
        const chunk = wanted.slice(i, i + 50);
        try {
          const got = await (sc === "all" ? fetcher(chunk) : fetcher(chunk, sc));
          const byId = new Map(got.map((s) => [s.id, s]));
          setCache((c) => { const n = new Map(c); chunk.forEach((id) => { const s = byId.get(id); n.set(k(id), s ? { status: "ready", info: s } : { status: "missing" }); }); return n; });
        } catch {
          setCache((c) => { const n = new Map(c); chunk.forEach((id) => n.set(k(id), { status: "error" })); return n; });
        } finally { chunk.forEach((id) => inflight.current.delete(k(id))); }
      }
    })();
  }, [fetcher]);

  const value = useMemo<Ctx>(() => ({ get: (id, property) => cache.get(`${property && property !== "all" ? property : "all"}|${id}`), request }), [cache, request]);
  return <SourcesCtx.Provider value={value}>{children}</SourcesCtx.Provider>;
}
export const useSources = () => useContext(SourcesCtx);
