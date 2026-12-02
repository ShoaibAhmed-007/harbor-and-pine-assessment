import { normalizeText } from "./normalize";

// Quantities with their units, shared by the premise-correction rule (entailment.ts) and the numerical-conflict checks (conflicts.ts).
const UNIT_RE = /(\$)\s?(\d[\d,]*(?:\.\d+)?)|(\d[\d,]*(?:\.\d+)?)\s?(%|percent|hours?|hrs?|minutes?|mins?|days?|nights?|weeks?|months?|miles?|lbs?|pounds?)\b/g;
export function quantityUnits(text: string): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  for (const m of normalizeText(text).matchAll(UNIT_RE)) {
    const unit = m[1] ? "money" : m[4].replace(/^percent$/, "%").replace(/^(hrs?)$/, "hour").replace(/^(mins?)$/, "minute").replace(/s$/, "");
    const value = (m[2] ?? m[3]).replace(/,/g, "");
    (out.get(unit) ?? out.set(unit, new Set()).get(unit)!).add(value);
  }
  return out;
}

// Quantities converted to a base unit per DIMENSION (time in minutes, money, percent, mass, distance), so "24 hours" and "1 day" are the same
// value and "4 hours" and "3 days" are different values of the same dimension.
const BASE: Record<string, [string, number]> = {
  minute: ["time", 1], hour: ["time", 60], day: ["time", 1440], week: ["time", 10080], month: ["time", 43200],
  "%": ["percent", 1], money: ["money", 1], lb: ["mass", 1], pound: ["mass", 1], mile: ["distance", 1],
};
export function quantityByDimension(text: string): Map<string, Set<number>> {
  const out = new Map<string, Set<number>>();
  for (const [unit, values] of quantityUnits(text)) {
    const b = BASE[unit];
    if (!b) continue;                                                   // e.g. "nights": not a comparable dimension
    for (const v of values) { const n = Number(v) * b[1]; if (Number.isFinite(n)) (out.get(b[0]) ?? out.set(b[0], new Set()).get(b[0])!).add(n); }
  }
  return out;
}
