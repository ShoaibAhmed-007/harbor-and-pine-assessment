import type { HistoryMessage } from "@/lib/rag/rewrite";
import { isScopedProperty } from "@/lib/shared/properties";

// Conversation history for the follow-up query rewrite (A6 step 1). When the current request is scoped to one property, assistant messages are used
// only if they were generated under THAT SAME property, using the `property_scope` stored with each answer. An answer generated under All properties,
// under a different property, or stored before property scoping existed (no `property_scope`: unknown, so treated conservatively) is NOT shown to the
// rewrite model, because it can carry another property's rules. The employee's own earlier questions are kept: they are the employee's words, not SOP
// content, and keep the follow-up resolvable ("and what about the fee?"). An unscoped request sees the history exactly as before.
export interface HistoryRow { id?: string; role?: string; content?: unknown; status?: string | null; answer?: unknown }

const storedScope = (answer: unknown): string | null => {
  const v = (answer as { property_scope?: unknown } | null | undefined)?.property_scope;
  return typeof v === "string" ? v : null;
};

// `rows` newest first (as read). Returns the last `max` usable messages, oldest first.
export function buildRewriteHistory(rows: HistoryRow[], opts: { excludeId?: string; property?: string; max: number }): HistoryMessage[] {
  const scoped = isScopedProperty(opts.property);
  return rows
    .filter((m) => m.id !== opts.excludeId && (m.role === "user" || m.role === "assistant") && typeof m.content === "string" && m.content.trim() && m.status !== "error")
    .filter((m) => !scoped || m.role === "user" || storedScope(m.answer) === opts.property)
    .slice(0, opts.max).reverse().map((m) => ({ role: m.role as "user" | "assistant", content: m.content as string }));
}
