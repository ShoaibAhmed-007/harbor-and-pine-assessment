"use client";

import { Fragment, type ReactNode } from "react";
import { unified } from "unified";
import remarkParse from "remark-parse";
import remarkGfm from "remark-gfm";
import type { Root, RootContent, PhrasingContent } from "mdast";

// Safe Markdown rendering for SOP text (A10): built from the parsed tree, never from raw HTML. HTML nodes are shown as
// plain text, images as their alt text (no remote loads), and links only when the URL is http, https or mailto.
const parser = unified().use(remarkParse).use(remarkGfm);
const SAFE_URL = /^(https?:|mailto:)/i;

function inline(nodes: PhrasingContent[], key: string): ReactNode[] {
  return nodes.map((n, i) => {
    const k = `${key}.${i}`;
    switch (n.type) {
      case "text": return <Fragment key={k}>{n.value}</Fragment>;
      case "strong": return <strong key={k}>{inline(n.children, k)}</strong>;
      case "emphasis": return <em key={k}>{inline(n.children, k)}</em>;
      case "delete": return <del key={k}>{inline(n.children, k)}</del>;
      case "inlineCode": return <code key={k} className="rounded bg-slate-100 px-1 text-[0.85em]">{n.value}</code>;
      case "break": return <br key={k} />;
      case "link": return SAFE_URL.test(n.url)
        ? <a key={k} href={n.url} target="_blank" rel="noopener noreferrer" className="text-[var(--navy)] underline">{inline(n.children, k)}</a>
        : <Fragment key={k}>{inline(n.children, k)}</Fragment>;
      case "image": return <Fragment key={k}>{n.alt ?? ""}</Fragment>;
      case "html": return <Fragment key={k}>{n.value}</Fragment>;
      default: return null;
    }
  });
}

function block(n: RootContent, key: string): ReactNode {
  switch (n.type) {
    case "heading": return <p key={key} className="mt-2 font-semibold">{inline(n.children, key)}</p>;
    case "paragraph": return <p key={key} className="mt-2 first:mt-0">{inline(n.children, key)}</p>;
    case "blockquote": return <blockquote key={key} className="mt-2 border-l-2 border-slate-300 pl-3 text-slate-700">{n.children.map((c, i) => block(c, `${key}.${i}`))}</blockquote>;
    case "list": {
      const items = n.children.map((li, i) => <li key={`${key}.${i}`}>{li.children.map((c, j) => block(c, `${key}.${i}.${j}`))}</li>);
      return n.ordered ? <ol key={key} className="mt-2 list-decimal pl-5">{items}</ol> : <ul key={key} className="mt-2 list-disc pl-5">{items}</ul>;
    }
    case "table": {
      const [head, ...rows] = n.children;
      return (
        <div key={key} className="mt-2 overflow-x-auto">
          <table className="min-w-full border-collapse text-left text-xs">
            <thead><tr>{head.children.map((c, i) => <th key={i} scope="col" className="border border-slate-300 bg-slate-100 px-2 py-1 font-semibold">{inline(c.children, `${key}.h${i}`)}</th>)}</tr></thead>
            <tbody>{rows.map((r, ri) => <tr key={ri}>{r.children.map((c, ci) => <td key={ci} className="border border-slate-300 px-2 py-1 align-top">{inline(c.children, `${key}.${ri}.${ci}`)}</td>)}</tr>)}</tbody>
          </table>
        </div>
      );
    }
    case "code": return <pre key={key} className="mt-2 overflow-x-auto rounded bg-slate-100 p-2 text-xs">{n.value}</pre>;
    case "thematicBreak": return <hr key={key} className="my-2 border-slate-200" />;
    case "html": return <p key={key} className="mt-2">{n.value}</p>;
    default: return null;
  }
}

// Display-only formatting of ONE verified quote fragment. The fragment text itself is verified verbatim by the server; here its
// Markdown markers are interpreted instead of shown raw: table rows become cells separated by " | ", **bold** becomes bold, and a
// leading blockquote marker is dropped. Nothing is added, reordered or paraphrased.
export function QuoteText({ text }: { text: string }) {
  if (text.includes("|")) {
    const cells = text.split("|").map((c) => c.trim()).filter((c) => c.length > 0);
    return <>{cells.map((c, i) => <Fragment key={i}>{i > 0 && " | "}<QuoteText text={c.replace(/\|/g, "")} /></Fragment>)}</>;
  }
  const first = (parser.parse(text) as Root).children[0];
  const para = first?.type === "blockquote" ? first.children[0] : first;
  return <>{para?.type === "paragraph" ? inline(para.children, "q") : text}</>;
}

export default function Markdown({ source }: { source: string }) {
  const tree = parser.parse(source) as Root;
  return <div className="text-sm leading-relaxed">{tree.children.map((n, i) => block(n, String(i)))}</div>;
}
