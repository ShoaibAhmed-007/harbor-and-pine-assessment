import { unified } from "unified";
import remarkParse from "remark-parse";
import remarkGfm from "remark-gfm";
import { toString } from "mdast-util-to-string";
import type { Root } from "mdast";
import { TEMPLATE_RE } from "@/lib/ingest/parse";

export interface TemplateCard { id: string; title: string; text: string; markdown: string }

// A7: a template claim renders a card whose text is the ORIGINAL blockquote of template_id in the cited
// section's content_md, never model text. A template is a paragraph of only bold text matching TEMPLATE_RE,
// immediately followed by a blockquote (the same rule the chunker uses to fill template_ids).
export function extractTemplateCard(contentMd: string, templateId: string): TemplateCard | null {
  const raw = contentMd.replace(/\r\n?/g, "\n");
  const nodes = (unified().use(remarkParse).use(remarkGfm).parse(raw) as Root).children;
  for (let i = 0; i < nodes.length - 1; i++) {
    const n = nodes[i], next = nodes[i + 1];
    if (n.type !== "paragraph" || n.children.length !== 1 || n.children[0].type !== "strong") continue;
    const label = toString(n).trim();
    const m = label.match(TEMPLATE_RE);
    if (!m || m[1] !== templateId || next.type !== "blockquote") continue;
    const markdown = raw.slice(next.position!.start.offset!, next.position!.end.offset!);
    const text = markdown.split("\n").map((l) => l.replace(/^\s*>\s?/, "")).join("\n").trim();
    return { id: templateId, title: label, text, markdown };
  }
  return null;
}
