"use client";

import { useCallback, useSyncExternalStore } from "react";
import { ALL_PROPERTIES, propertyById, type PropertyId } from "@/lib/shared/properties";

// The selected RETRIEVAL property (which SOP sections a question may use). It is independent of the visual atmosphere
// (useAtmosphere): the property selector sets both, but they are stored and read separately. Per-browser convenience (localStorage,
// always in try/catch, in-memory fallback); a stored value that is not a canonical property falls back to "all".
const KEY = "hp.property";
const listeners = new Set<() => void>();
let memo: PropertyId | null = null;
function read(): PropertyId {
  try { const p = propertyById(window.localStorage.getItem(KEY)); return p ? p.id : ALL_PROPERTIES; }   // storage is the source of truth when it works
  catch { return memo ?? ALL_PROPERTIES; }                                                           // in-memory only when storage is unavailable
}
const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };

export function useProperty() {
  const id = useSyncExternalStore(subscribe, read, () => ALL_PROPERTIES as PropertyId);
  const set = useCallback((next: string) => {
    const valid = propertyById(next)?.id ?? ALL_PROPERTIES;
    memo = valid;
    try { window.localStorage.setItem(KEY, valid); } catch { /* storage unavailable */ }
    listeners.forEach((l) => l());
  }, []);
  return [id, set] as const;
}
