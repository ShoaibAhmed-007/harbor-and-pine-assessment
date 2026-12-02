import type { UiAnswer } from "./types";

// B3: what an answer needs before staff act on it, taken ONLY from fields the pipeline already verified. No answer text is searched for words.
//   approval    a verified claim of kind "authority": an approval or permission with its actor (checked against the quote by D4).
//   conflict    a "contradiction" relationship between sources; the owners are the SOP documents' owners.
//   escalation  an "ambiguity" relationship: it is unclear which SOP applies, and the server's own recommendation is to escalate to the owners.
// Not available from structured data, and therefore NOT shown: an escalation that an SOP states inside an ordinary procedure sentence
// ("call the on-call manager"). Such a sentence is cited as usual; flagging it would need keyword inference or a schema change.
export type SignOffKind = "approval" | "conflict" | "escalation";
export interface SignOffItem { kind: SignOffKind; label: string; detail: string; roles: string[] }

const unique = (xs: string[]) => [...new Set(xs.map((x) => x.trim()).filter(Boolean))];
const list = (xs: string[]) => (xs.length <= 1 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`);

export function buildSignOff(answer: UiAnswer): SignOffItem[] {
  if (answer.status === "not_covered") return [];
  const span = (askId: string) => answer.asks.find((a) => a.id === askId)?.question_span.trim() ?? "";
  const items: SignOffItem[] = [];

  for (const r of answer.relationships) {
    if (r.type === "complementary") continue;
    const roles = unique(r.owners);
    const about = span(r.ask_id) ? ` on “${span(r.ask_id)}”` : "";
    if (r.type === "contradiction") {
      items.push({ kind: "conflict", label: "Conflicting SOPs", roles,
        detail: `The SOPs give different instructions${about}. Get clarification${roles.length ? ` from ${list(roles)}` : ""} before confirming anything.` });
    } else {
      items.push({ kind: "escalation", label: "Escalation required", roles,
        detail: `It is unclear which SOP applies${about}. Escalate${roles.length ? ` to ${list(roles)}` : " to the SOP owners"} before confirming anything.` });
    }
  }

  const actors = unique(answer.claims.filter((c) => c.kind === "authority" && c.actor).map((c) => c.actor!));
  if (actors.length) items.push({ kind: "approval", label: "Approval required", roles: actors,
    detail: `The SOP gives ${list(actors)} the authority here. Do not confirm the action to the guest until it is approved.` });

  return items;
}
