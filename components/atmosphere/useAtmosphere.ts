"use client";

import { useCallback, useSyncExternalStore } from "react";
import { ATMOSPHERES, DEFAULT_ATMOSPHERE, getAtmosphere } from "@/lib/ui/atmospheres";

// The selected atmosphere is a per-browser convenience (localStorage, always wrapped in try/catch) with an in-memory fallback.
const KEY = "hp.atmosphere";
const listeners = new Set<() => void>();
let memo: string | null = null;
function read(): string {
  if (memo) return memo;
  try { const v = window.localStorage.getItem(KEY); if (v && ATMOSPHERES.some((a) => a.id === v)) return v; } catch { /* storage unavailable */ }
  return DEFAULT_ATMOSPHERE;
}
const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };

export function useAtmosphere() {
  const id = useSyncExternalStore(subscribe, read, () => DEFAULT_ATMOSPHERE);
  const set = useCallback((next: string) => {
    const valid = getAtmosphere(next).id;
    memo = valid;
    try { window.localStorage.setItem(KEY, valid); } catch { /* storage unavailable */ }
    listeners.forEach((l) => l());
  }, []);
  return [id, set] as const;
}
