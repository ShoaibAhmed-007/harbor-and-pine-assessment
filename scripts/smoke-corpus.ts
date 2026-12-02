import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { parseSopMarkdown, type ParsedDocument } from "@/lib/ingest/parse";
import { buildNameMasks } from "@/lib/rag/numbers";
import type { ContextSection } from "@/lib/rag/types";

// The real /sops, parsed locally (no database, no network). Used by the model smoke harness to build the exact context a
// retrieval step would hand the model, with opaque handles S1..Sn in the order given.
export interface SmokeCorpus {
  docs: ParsedDocument[];
  nameMasks: string[];
  context(keys: string[]): Map<string, ContextSection>;
}

export function loadSmokeCorpus(sopsDir: string): SmokeCorpus {
  const docs = readdirSync(sopsDir).filter((f) => f.endsWith(".md")).sort()
    .map((f) => parseSopMarkdown(readFileSync(path.join(sopsDir, f), "utf8"), f));
  const all = docs.flatMap((doc) => doc.sections.map((s) => ({ doc, s })));
  return {
    docs,
    nameMasks: buildNameMasks(all.map(({ s }) => s)),
    context(keys) {
      const m = new Map<string, ContextSection>();
      keys.forEach((k, i) => {
        const hit = all.find(({ s }) => s.section_key === k);
        if (!hit) throw new Error(`smoke corpus: no section ${k}`);
        const { doc, s } = hit, handle = `S${i + 1}`;
        m.set(handle, { handle, section_id: `local-${k}`, section_key: s.section_key, part: s.part, doc_key: doc.doc_key, doc_title: doc.title,
          doc_owner: doc.owner, last_reviewed: doc.last_reviewed, doc_version: 1, numbering: s.numbering, heading: s.heading, heading_path: s.heading_path,
          content_md: s.content_md, template_ids: s.template_ids, xrefs: s.xrefs, via_xref: false,
          retrieval: { rrf: 0, vec_rank: null, fts_rank: null, cosine: null, lex_cov: 0 } });
      });
      return m;
    },
  };
}
