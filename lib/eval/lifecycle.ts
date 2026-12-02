import type { ParsedDocument } from "@/lib/ingest/parse";
import type { PipelineOutcome } from "@/lib/rag/pipeline";
import type { GoldenCase } from "@/lib/rag/retrieval-metrics";
import { evaluateAnswer } from "./case-eval";
import type { UiAnswer } from "@/lib/shared/types";

// E7: the G33 and G34 lifecycle runs (SPEC v1.1 A12; M3 task 6 and exit criteria), as a runner whose every side effect is injected:
// ingestion, soft delete, check-index, the pipeline, section reads and the source-card currency lookup. The same logic runs against
// scripted fakes in unit tests and against the isolated local database in the integration test; on hp-dev it needs real models and is
// outside the approved evaluation schedule (3 question-runs), so it runs only with an explicit approval (see lib/eval/plan.ts).
//
//   G33: ingest a copy of SOP 02 with both '$40' occurrences changed to '$45'; ask the fee question. Pass: answered, key fact $45, no
//        match for $40, the citation points to the NEW version's SOP02#5.1 and no inactive section is in the retrieved context.
//        Re-ingest /sops/02 to revert; the earlier citation now shows 'updated since'.
//   G34: ingest fixture SOP98; ask the umbrella question. Pass: answered, key fact 2 days, cites SOP98#1. Soft-delete SOP98, ask again:
//        not_covered, and the earlier citation still opens with 'removed'. Ingest SOP98 again: version 2. Finally soft-delete it.
//   check-index runs after every operation.
export const G33_QUESTION = "What is the fee for a 1:30 PM late check-out?";
export const G34_QUESTION = "How long can a guest borrow the evaluation umbrella?";
const g = (id: string, over: Partial<GoldenCase>): GoldenCase => ({ id, category: "lifecycle", question: "", expected_status: ["answered"], key_facts: [], forbidden: [], expected_sections: [], acceptable_sections: [],
  expect_relationship: null, expect_actor: [], holdout: false, setup: null, ...over }) as GoldenCase;
export const G33_CASE = g("G33", { question: G33_QUESTION, key_facts: [["\\$45"]], forbidden: ["\\$40\\b"], expected_sections: ["SOP02#5.1"] });
export const G34_CASE_A = g("G34", { question: G34_QUESTION, key_facts: [["2 days"]], expected_sections: ["SOP98#1"] });
export const G34_CASE_B = g("G34", { question: G34_QUESTION, expected_status: ["not_covered"] });

export type Currency = "current" | "updated" | "removed" | "unavailable";
export interface LifecycleDeps {
  sop02: { filename: string; markdown: string };
  parse(markdown: string, filename: string): ParsedDocument;
  fixture98: ParsedDocument;
  ingest(docs: ParsedDocument[]): Promise<{ errors: string[]; added: string[]; changed: string[]; unchanged: string[] }>;
  softDelete(docKeys: string[]): Promise<void>;
  checkIndex(): Promise<string[]>;
  ask(caseId: string, question: string): Promise<PipelineOutcome>;                 // one question-run (the caller counts it)
  activeSectionId(sectionKey: string): Promise<string | null>;
  inactiveAmong(sectionIds: string[]): Promise<string[]>;                           // which of these ids are NOT active
  currency(sectionId: string): Promise<Currency>;                                   // the source-card state for a historical citation
  latestVersion(docKey: string): Promise<number | null>;
  stopReason(): string | null;                                                       // budget guard
}
export interface Step { name: string; ok: boolean; detail?: string }
export interface LifecycleReport { steps: Step[]; pass: boolean; stopped: string | null; questionRuns: number }

export async function runLifecycle(d: LifecycleDeps): Promise<LifecycleReport> {
  const steps: Step[] = [];
  let questionRuns = 0, stopped: string | null = null;
  const step = (name: string, ok: boolean, detail?: string) => { steps.push({ name, ok, detail }); return ok; };
  const index = async (after: string) => { const p = await d.checkIndex(); return step(`check-index after ${after}`, p.length === 0, p.length ? p.slice(0, 3).join("; ") : undefined); };
  const ask = async (caseId: string, q: string) => { questionRuns++; const o = await d.ask(caseId, q); stopped ??= d.stopReason(); return o; };
  const answerOf = (o: PipelineOutcome): UiAnswer | null => (o.kind === "answer" ? (o.answer as UiAnswer) : null);
  const judge = (label: string, c: GoldenCase, o: PipelineOutcome) => {
    const a = answerOf(o);
    if (!a) return step(`${label}: the pipeline completed`, false, o.kind === "error" ? `${o.stage}:${o.code}` : "no answer");
    const r = evaluateAnswer(c, a);
    for (const k of r.checks.filter((x) => !x.ok)) step(`${label}: ${k.name}`, false, k.detail);
    return step(`${label}: case rules`, r.pass);
  };
  let sop02Modified = false, sop98Active = false;
  try {
    // ---- G33 ----
    const count = (d.sop02.markdown.match(/\$40\b/g) ?? []).length;
    if (!step("G33: SOP 02 contains exactly two '$40' occurrences (section 5.1 table and section 6)", count === 2, `found ${count}`)) return { steps, pass: false, stopped, questionRuns };
    const modified = d.parse(d.sop02.markdown.replace(/\$40\b/g, "$45"), d.sop02.filename);
    const r1 = await d.ingest([modified]);
    sop02Modified = r1.errors.length === 0;
    step("G33: the modified SOP 02 was ingested as a new version", r1.errors.length === 0 && r1.changed.includes("SOP02"), r1.errors.join("; ") || `changed=${r1.changed.join(",")}`);
    await index("ingesting the modified SOP 02");
    if (!stopped && sop02Modified) {
      const o = await ask("G33", G33_QUESTION);
      judge("G33", G33_CASE, o);
      const a = answerOf(o);
      const newId = await d.activeSectionId("SOP02#5.1");
      const cited = a?.claims.find((c) => c.section_key === "SOP02#5.1")?.section_id ?? null;
      step("G33: the citation points to the new version's SOP02#5.1", Boolean(newId && cited === newId), cited ? `cited section is ${cited === newId ? "the active one" : "not the active one"}` : "no SOP02#5.1 citation");
      const ctxIds = o.kind === "answer" ? [...o.context.values()].map((s) => s.section_id) : [];
      const inactive = await d.inactiveAmong(ctxIds);
      step("G33: no inactive section was retrieved", inactive.length === 0, inactive.length ? `${inactive.length} inactive section(s) in the context` : undefined);
      // revert
      const r2 = await d.ingest([d.parse(d.sop02.markdown, d.sop02.filename)]);
      sop02Modified = !(r2.errors.length === 0);
      step("G33: SOP 02 was reverted to the original (a newer version)", r2.errors.length === 0 && r2.changed.includes("SOP02"), r2.errors.join("; ") || undefined);
      await index("reverting SOP 02");
      if (cited) { const cur = await d.currency(cited); step("G33: the earlier citation now shows 'updated since'", cur === "updated", `state: ${cur}`); }
    }

    // ---- G34 ----
    if (!stopped) {
      const r3 = await d.ingest([d.fixture98]);
      sop98Active = r3.errors.length === 0;
      const v1 = await d.latestVersion("SOP98");
      // On a database that has never held SOP98 this is version 1; with earlier history it is simply the next version. Either way it is a NEW active version.
      step("G34: fixture SOP98 was ingested as a new active version", r3.errors.length === 0 && (r3.added.includes("SOP98") || r3.changed.includes("SOP98")) && v1 !== null, r3.errors.join("; ") || `version ${v1}`);
      await index("ingesting SOP98");
      let firstCitation: string | null = null;
      if (!stopped && sop98Active) {
        const o = await ask("G34a", G34_QUESTION);
        judge("G34 (before delete)", G34_CASE_A, o);
        firstCitation = answerOf(o)?.claims.find((c) => c.section_key === "SOP98#1")?.section_id ?? null;
        await d.softDelete(["SOP98"]); sop98Active = false;
        await index("soft-deleting SOP98");
        if (!stopped) {
          const o2 = await ask("G34b", G34_QUESTION);
          judge("G34 (after delete)", G34_CASE_B, o2);
          if (firstCitation) { const cur = await d.currency(firstCitation); step("G34: the earlier citation still opens, with 'removed'", cur === "removed", `state: ${cur}`); }
          else step("G34: the earlier citation still opens, with 'removed'", false, "there was no SOP98#1 citation to check");
        }
        const r4 = await d.ingest([d.fixture98]);
        sop98Active = r4.errors.length === 0;
        const v = await d.latestVersion("SOP98");
        step("G34: ingesting SOP98 again creates the next version (delete then re-add)", r4.errors.length === 0 && v1 !== null && v === v1 + 1, `version ${v1} -> ${v}`);
        await index("re-adding SOP98");
      }
    }
  } finally {
    // Cleanup runs even after a failure or a stop. It may be refused by a tripped budget guard; the report then says so.
    try { if (sop02Modified) { const r = await d.ingest([d.parse(d.sop02.markdown, d.sop02.filename)]); step("cleanup: SOP 02 restored", r.errors.length === 0, r.errors.join("; ") || undefined); } } catch { step("cleanup: SOP 02 restored", false, "failed: check hp-dev SOP 02 by hand"); }
    try { if (sop98Active) { await d.softDelete(["SOP98"]); await index("the final soft delete of SOP98"); } } catch { step("cleanup: SOP98 soft-deleted", false, "failed: check hp-dev SOP98 by hand"); }
  }
  return { steps, pass: steps.every((s) => s.ok) && !stopped, stopped, questionRuns };
}

export function renderLifecycle(r: LifecycleReport, label: string): string {
  return ["# Lifecycle evaluation (G33, G34)", "", `**${label}**`, "", r.stopped ? `**STOPPED BY A HARD LIMIT: ${r.stopped}.** Steps not reached did not run.` : `Result: **${r.pass ? "PASS" : "FAIL"}**`, `Question-runs: ${r.questionRuns}`, "",
    "| Step | Result | Detail |", "| --- | --- | --- |", ...r.steps.map((s) => `| ${s.name} | ${s.ok ? "PASS" : "FAIL"} | ${s.detail ?? ""} |`), ""].join("\n");
}
