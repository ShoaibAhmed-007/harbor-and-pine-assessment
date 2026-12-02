import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { parseSopMarkdown, type ParsedDocument, type ParsedSection } from "@/lib/ingest/parse";
import { buildNameMasks } from "@/lib/rag/numbers";
import type { ContextSection } from "@/lib/rag/types";
import type { ModelOutput } from "@/lib/rag/schema";

// Real SOP text from /sops for every verification test. No invented policy content lives in these tests.
const dir = path.resolve(__dirname, "../../sops");
export const docs: ParsedDocument[] = readdirSync(dir).filter((f) => f.endsWith(".md")).sort()
  .map((f) => parseSopMarkdown(readFileSync(path.join(dir, f), "utf8"), f));
export const allSections: { doc: ParsedDocument; s: ParsedSection }[] = docs.flatMap((doc) => doc.sections.map((s) => ({ doc, s })));
export const nameMasks = buildNameMasks(allSections.map(({ s }) => s));

export function section(key: string): { doc: ParsedDocument; s: ParsedSection } {
  const hit = allSections.find(({ s }) => s.section_key === key);
  if (!hit) throw new Error(`fixture: no section ${key}`);
  return hit;
}
export function owner(docKey: string): string { return docs.find((d) => d.doc_key === docKey)!.owner!; }

// Handles S1..Sn in the order given, exactly like the retrieval step assigns them.
export function ctx(...keys: string[]): Map<string, ContextSection> {
  const m = new Map<string, ContextSection>();
  keys.forEach((k, i) => {
    const { doc, s } = section(k);
    const handle = `S${i + 1}`;
    m.set(handle, {
      handle, section_id: `id-${k}`, section_key: s.section_key, part: s.part, doc_key: doc.doc_key, doc_title: doc.title,
      doc_owner: doc.owner, last_reviewed: doc.last_reviewed, doc_version: 1, numbering: s.numbering, heading: s.heading,
      heading_path: s.heading_path, content_md: s.content_md, template_ids: s.template_ids, xrefs: s.xrefs, via_xref: false,
      retrieval: { rrf: 0, vec_rank: null, fts_rank: null, cosine: null, lex_cov: 0 },
    });
  });
  return m;
}

export const emptyOutput = (): ModelOutput => ({ asks: [], asker_role_claim: false, claims: [], relationships: [], not_covered: [] });
export const claim = (over: Partial<ModelOutput["claims"][number]> & { handle: string }): ModelOutput["claims"][number] => ({
  id: "c1", ask_id: "a1", kind: "fact", text: "placeholder", quote_fragments: [], actor: null, template_id: null, ...over,
});
export const ask = (id = "a1", question_span = "late check-out") => ({ id, question_span });
