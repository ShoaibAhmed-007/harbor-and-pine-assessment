// SOP05#5.1 -> "SOP 05 · §5.1"; unnumbered subsections keep their slug: SOP01#4/bellview-tower-1207-extra-step.
export function chipLabel(sectionKey: string): string {
  const m = sectionKey.match(/^SOP(\d+)#(.+)$/);
  if (!m) return sectionKey;
  const [, num, rest] = m;
  if (rest === "0") return `SOP ${num} · preamble`;
  const [numbering, slug] = rest.split("/");
  return slug ? `SOP ${num} · §${numbering} ${slug.replace(/-/g, " ")}` : `SOP ${num} · §${numbering}`;
}
