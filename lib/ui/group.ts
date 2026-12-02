import type { UiSession } from "@/lib/shared/types";

// Sidebar history grouped by day (A11). Pure, so it is unit-tested.
export interface SessionGroup { label: string; sessions: UiSession[] }

const dayStart = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();

export function groupByDay(sessions: UiSession[], now: Date = new Date()): SessionGroup[] {
  const today = dayStart(now);
  const DAY = 86_400_000;
  const sorted = [...sessions].sort((a, b) => Date.parse(b.updated_at) - Date.parse(a.updated_at));
  const groups: SessionGroup[] = [];
  for (const s of sorted) {
    const t = dayStart(new Date(s.updated_at));
    const label = t >= today ? "Today" : t >= today - DAY ? "Yesterday" : t >= today - 7 * DAY ? "Previous 7 days"
      : new Date(s.updated_at).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
    const last = groups[groups.length - 1];
    if (last && last.label === label) last.sessions.push(s); else groups.push({ label, sessions: [s] });
  }
  return groups;
}
