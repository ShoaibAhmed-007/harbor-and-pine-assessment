import { createHash } from "node:crypto";
import { unified } from "unified";
import remarkParse from "remark-parse";
import remarkGfm from "remark-gfm";
import { toString } from "mdast-util-to-string";
import type { Root, RootContent, Heading, Table } from "mdast";

// A5: stable keys, metadata extraction and structure-aware chunking.

export type Xref = { doc_key: string; section: string | null; raw: string };
export type ParsedSection = {
  section_key: string; part: number; parent_key: string | null; depth: number; ordinal: number;
  numbering: string | null; heading: string | null; heading_path: string[]; content_md: string;
  content_hash: string; embed_text: string; embed_hash: string; template_ids: string[]; xrefs: Xref[];
  token_count: number;
};
export type ParsedDocument = {
  doc_key: string; number: number | null; title: string; owner: string | null; applies_to: string | null;
  last_reviewed: string | null; metadata: Record<string, string>; source_filename: string;
  content_hash: string; raw_markdown: string; sections: ParsedSection[]; warnings: string[]; errors: string[];
};

export const MAX_SECTION_TOKENS = 900;
export const MAX_SECTIONS = 200;
export const TEMPLATE_RE = /^([A-Z]{1,2}\d)\s+[–-]\s+.+$/;

export const sha256 = (s: string) => createHash("sha256").update(s, "utf8").digest("hex");
export const normalizeEol = (s: string) => s.replace(/\r\n?/g, "\n");
export const estimateTokens = (s: string) => Math.ceil(s.length / 4);
const slug = (s: string) => s.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");

function docKeyFrom(h1: string | null, filename: string): { key: string; number: number | null } {
  const m = h1?.match(/^SOP\s+(\d{1,3})\b/i);
  if (m) return { key: `SOP${m[1].padStart(2, "0")}`, number: Number(m[1]) };
  const f = filename.match(/^(\d{1,3})-/);
  if (f) return { key: `SOP${f[1].padStart(2, "0")}`, number: Number(f[1]) };
  return { key: `DOC-${slug(filename.replace(/\.md$/i, ""))}`, number: null };
}

// Bold metadata lines such as "**Owner of this SOP:** Guest Experience Lead".
function parseMetadata(preamble: string): Record<string, string> {
  const meta: Record<string, string> = {};
  for (const line of preamble.split("\n")) {
    const m = line.match(/^\s*\*\*([^*:]+):\*\*\s*(.+?)\s*$/);
    if (m) meta[m[1].trim()] = m[2].trim();
  }
  return meta;
}

// A template is a paragraph that is only bold text matching TEMPLATE_RE, immediately followed by a blockquote.
function templateIds(nodes: RootContent[]): string[] {
  const ids: string[] = [];
  nodes.forEach((n, i) => {
    if (n.type !== "paragraph" || n.children.length !== 1 || n.children[0].type !== "strong") return;
    const m = toString(n).trim().match(TEMPLATE_RE);
    if (m && nodes[i + 1]?.type === "blockquote") ids.push(m[1]);
  });
  return ids;
}

// 'SOP NN', 'SOP NN section M', 'SOP NN Title'; bare 'section M' targets the same document.
export function extractXrefs(text: string, selfKey: string): Xref[] {
  const out: Xref[] = [];
  const seen = new Set<string>();
  const add = (doc_key: string, section: string | null, raw: string) => {
    const k = `${doc_key}#${section ?? ""}`;
    if (!seen.has(k)) { seen.add(k); out.push({ doc_key, section, raw }); }
  };
  const cross = /\bSOP\s+(\d{1,3})(?:\s+section\s+(\d+(?:\.\d+)?))?/gi;
  const crossSpans: [number, number][] = [];
  for (const m of text.matchAll(cross)) {
    const key = `SOP${m[1].padStart(2, "0")}`;
    if (key !== selfKey || m[2]) add(key, m[2] ?? null, m[0]);
    crossSpans.push([m.index!, m.index! + m[0].length]);
  }
  for (const m of text.matchAll(/\bsection\s+(\d+(?:\.\d+)?)\b/gi)) {
    const inCross = crossSpans.some(([s, e]) => m.index! >= s && m.index! < e);
    if (!inCross) add(selfKey, m[1], m[0]);
  }
  return out;
}

type Block = { node: RootContent; start: number; end: number };

function splitOversized(content: string, blocks: Block[], base: number): string[] {
  if (estimateTokens(content) <= MAX_SECTION_TOKENS) return [content];
  const pieces: string[] = [];
  let cur = "";
  const flush = () => { if (cur.trim()) pieces.push(cur.trim()); cur = ""; };
  for (const b of blocks) {
    const text = content.slice(b.start - base, b.end - base);
    if (b.node.type === "table" && estimateTokens(text) > MAX_SECTION_TOKENS) {
      flush();
      const lines = text.split("\n");
      const header = lines.slice(0, 2).join("\n");
      let part = header;
      for (const row of lines.slice(2)) {
        if (estimateTokens(part + "\n" + row) > MAX_SECTION_TOKENS && part !== header) { pieces.push(part); part = header; }
        part += "\n" + row;
      }
      pieces.push(part);
      continue;
    }
    if (cur && estimateTokens(cur + "\n\n" + text) > MAX_SECTION_TOKENS) flush();
    cur += (cur ? "\n\n" : "") + text;
  }
  flush();
  return pieces.length ? pieces : [content];
}

export function parseSopMarkdown(input: string, sourceFilename: string): ParsedDocument {
  const raw = normalizeEol(input);
  const warnings: string[] = [];
  const errors: string[] = [];
  const tree = unified().use(remarkParse).use(remarkGfm).parse(raw) as Root;
  const nodes = tree.children;
  const off = (n: RootContent, which: "start" | "end") => n.position![which].offset!;

  const h1 = nodes.find((n): n is Heading => n.type === "heading" && n.depth === 1);
  const title = h1 ? toString(h1).trim() : "";
  if (!h1) errors.push("missing H1");
  const { key: docKey, number } = docKeyFrom(title || null, sourceFilename);

  const heads = nodes
    .map((n, i) => ({ n, i }))
    .filter((x): x is { n: Heading; i: number } => x.n.type === "heading" && (x.n.depth === 2 || x.n.depth === 3));
  if (!heads.some((h) => h.n.depth === 2)) errors.push("no '##' section");

  const firstH2 = heads.find((h) => h.n.depth === 2);
  const preambleEnd = firstH2 ? off(firstH2.n, "start") : raw.length;
  const metadata = parseMetadata(raw.slice(0, preambleEnd));

  const sections: ParsedSection[] = [];
  const usedKeys = new Map<string, number>();
  const uniqueKey = (k: string) => {
    const n = (usedKeys.get(k) ?? 0) + 1;
    usedKeys.set(k, n);
    if (n === 1) return k;
    warnings.push(`duplicate section key ${k}; using ${k}-${n}`);
    return `${k}-${n}`;
  };
  let ordinal = 0;
  const emit = (key: string, parent: string | null, depth: number, numbering: string | null,
                heading: string | null, path: string[], start: number, end: number) => {
    const content = raw.slice(start, end).trim();
    if (!content) return;
    const inner = nodes.filter((n) => off(n, "start") >= start && off(n, "end") <= end)
      .map((n) => ({ node: n, start: off(n, "start"), end: off(n, "end") }));
    const contentStart = start + raw.slice(start, end).indexOf(content);
    const parts = splitOversized(content, inner, contentStart);
    if (parts.length > 1) warnings.push(`${key} split into ${parts.length} parts`);
    const ids = templateIds(inner.map((b) => b.node));
    parts.forEach((part, idx) => {
      const embed = `${path.join(" > ")}\n${part}`;
      sections.push({
        section_key: key, part: idx + 1, parent_key: parent, depth, ordinal: ordinal++, numbering, heading,
        heading_path: path, content_md: part, content_hash: sha256(part), embed_text: embed, embed_hash: sha256(embed),
        template_ids: ids, xrefs: extractXrefs(part, docKey), token_count: estimateTokens(part),
      });
    });
  };

  // Preamble (H1, metadata, rule) is section #0.
  emit(`${docKey}#0`, null, 0, "0", null, [title], 0, preambleEnd);

  let currentH2: { key: string; text: string } | null = null;
  heads.forEach((h, idx) => {
    const text = toString(h.n).trim();
    const start = off(h.n, "end");
    const next = heads[idx + 1];
    const end = next ? off(next.n, "start") : raw.length;
    if (h.n.depth === 2) {
      const m = text.match(/^(\d+)\.\s+/);
      const numbering = m ? m[1] : null;
      if (!m) warnings.push(`'##' heading without numbering: ${text}`);
      const key = uniqueKey(`${docKey}#${numbering ?? slug(text)}`);
      currentH2 = { key, text };
      emit(key, null, 1, numbering, text, [title, text], start, end); // text before first child only
    } else {
      const m = text.match(/^(\d+(?:\.\d+)+)\s+/);
      const parentKey = currentH2?.key ?? `${docKey}#0`;
      const key = uniqueKey(m ? `${docKey}#${m[1]}` : `${parentKey}/${slug(text)}`);
      const path = currentH2 ? [title, currentH2.text, text] : [title, text];
      emit(key, parentKey, 2, m ? m[1] : null, text, path, start, end);
    }
  });

  if (sections.length > MAX_SECTIONS) errors.push(`more than ${MAX_SECTIONS} sections`);
  // Tables must never be split mid-row: every table lies inside exactly one section part.
  for (const t of nodes.filter((n): n is Table => n.type === "table")) {
    const text = raw.slice(off(t, "start"), off(t, "end"));
    if (estimateTokens(text) <= MAX_SECTION_TOKENS && !sections.some((s) => s.content_md.includes(text))) {
      errors.push(`table at offset ${off(t, "start")} not contained in one section`);
    }
  }

  return {
    doc_key: docKey, number, title, owner: metadata["Owner of this SOP"] ?? null,
    applies_to: metadata["Applies to"] ?? null,
    last_reviewed: /^\d{4}-\d{2}-\d{2}$/.test(metadata["Last reviewed"] ?? "") ? metadata["Last reviewed"] : null,
    metadata, source_filename: sourceFilename, content_hash: sha256(raw), raw_markdown: raw, sections,
    warnings, errors,
  };
}
