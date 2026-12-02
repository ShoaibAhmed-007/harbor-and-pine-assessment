import { normalizeText } from "./normalize";
import { maskCompanyName } from "./applicability";
import { propertiesMentioned, type PropertyScope } from "./scope";

// What a source card may show of a full section for a property-scoped answer. This only decides DISPLAY: answer evidence and verified quotes
// are untouched (a quote is checked against the stored section text), and no SOP text is ever rewritten. Lines are kept byte-identical or removed.
//   - a table row whose first cell names properties that do not include the selected one is removed (rows for other properties);
//   - a bullet that starts with "<properties>:" or "At <properties>," for other properties only is removed;
//   - if any other line still names another property (a clause or exception inside a shared line, a roster table, a per-group value), the
//     section cannot be filtered safely: expansion is disabled and only the verified fragments (shown separately) are available.
export interface ScopedSource { content_md: string; expansion: "full" | "filtered" | "disabled"; hidden_rows: number }

const SEPARATOR = /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?\s*$/;
const mentions = (text: string, scope: PropertyScope) => propertiesMentioned(maskCompanyName(text), scope);
const cells = (line: string) => line.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map((c) => c.replace(/\*/g, "").trim());

export function mentionsOtherProperty(text: string, selected: string, scope: PropertyScope): boolean {
  return [...mentions(text, scope)].some((n) => n !== selected);
}

export function scopeSection(contentMd: string, propertyName: string, scope: PropertyScope): ScopedSource {
  const selected = normalizeText(propertyName);
  const lines = contentMd.split("\n");
  const kept: string[] = []; let hidden = 0;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const isRow = line.trim().startsWith("|") && !SEPARATOR.test(line);
    const isHeader = isRow && i + 1 < lines.length && SEPARATOR.test(lines[i + 1]);
    if (isRow && !isHeader) {
      const p = mentions(cells(line)[0] ?? "", scope);
      if (p.size && !p.has(selected)) { hidden++; continue; }
    } else if (/^\s*[-*]\s+/.test(line)) {
      const body = line.replace(/^\s*[-*]\s+/, "");
      const label = /^at\s+([^,:]+)[,:]/i.exec(body)?.[1] ?? (body.indexOf(":") > 0 && body.indexOf(":") <= 40 ? body.slice(0, body.indexOf(":")) : "");
      const p = label ? mentions(label, scope) : new Set<string>();
      if (p.size && !p.has(selected)) { hidden++; continue; }
    }
    kept.push(line);
  }
  const residual = kept.some((l) => !/^\s*#/.test(l) && mentionsOtherProperty(l, selected, scope));
  if (residual) return { content_md: "", expansion: "disabled", hidden_rows: hidden };
  return { content_md: hidden ? kept.join("\n") : contentMd, expansion: hidden ? "filtered" : "full", hidden_rows: hidden };
}
