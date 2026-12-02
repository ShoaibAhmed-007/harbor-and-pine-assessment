// The fixed strings live in lib/shared/strings.ts (client-safe, one definition shared with the UI).
export { ABSTENTION_OPENING, NOT_COVERED_SENTENCES, ROLE_NOTICE, BANNERS, GENERIC_ERROR, rateLimitMessage } from "@/lib/shared/strings";

// 'Recommended: escalate to the SOP owners ({owners}) before acting.' {owners} is the deduplicated owner metadata of the cited
// documents. With no owner metadata the parenthetical is omitted rather than shown empty (recorded in DECISIONS).
export function recommendation(owners: string[]): string {
  const uniq = [...new Set(owners.map((o) => o.trim()).filter(Boolean))];
  return uniq.length
    ? `Recommended: escalate to the SOP owners (${uniq.join(", ")}) before acting.`
    : "Recommended: escalate to the SOP owners before acting.";
}
