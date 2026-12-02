// Procedural landscape silhouettes (SVG path strings, no image assets). Deterministic (seeded) so server and client render identically.
import type { Silhouette } from "@/lib/ui/atmospheres";

const W = 1600, H = 300;
const f = (n: number) => n.toFixed(1);
function rng(seed: number) {
  let a = seed;
  return () => { a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const close = (d: string) => `${d} L${W} ${H} L0 ${H} Z`;

// Broadleaf canopy: clustered, lobed crowns with the occasional taller emergent tree.
function crowns(seed: number, base: number, minH: number, maxH: number, w: number) {
  const r = rng(seed); let x = -w; let d = `M${f(x)} ${H}`;
  while (x < W + w) {
    const tall = r() > 0.9 ? 1.5 : 1; const h = (minH + r() * (maxH - minH)) * tall; const lobes = 2 + Math.floor(r() * 3);
    const cw = (w * (0.9 + r() * 0.8)) / lobes; const floor = base - h * 0.45;
    for (let k = 0; k < lobes; k++) {
      const top = base - h * (0.75 + r() * 0.35) * (1 - Math.abs(k - (lobes - 1) / 2) * 0.12);
      d += ` L${f(x)} ${f(floor + r() * 6)} C${f(x - cw * 0.05)} ${f(top)} ${f(x + cw * 1.05)} ${f(top)} ${f(x + cw)} ${f(floor + r() * 6)}`; x += cw;
    }
  }
  return close(d);
}
// Conifer silhouettes (the "pine").
function pines(seed: number, base: number, minH: number, maxH: number, w: number) {
  const r = rng(seed); let x = -w; let d = `M${f(x)} ${H} L${f(x)} ${f(base)}`;
  while (x < W + w) {
    const h = minH + r() * (maxH - minH); const hw = w * (0.45 + r() * 0.2); const cx = x + hw;
    const L = [[1, .15], [.55, .15], [.8, .4], [.4, .4], [.6, .65], [.25, .65]];
    for (const [a, b] of L) d += ` L${f(cx - hw * a)} ${f(base - h * b)}`;
    d += ` L${f(cx)} ${f(base - h)}`;
    for (const [a, b] of [...L].reverse()) d += ` L${f(cx + hw * a)} ${f(base - h * b)}`;
    d += ` L${f(cx + hw)} ${f(base)}`; x += hw * 1.7;
  }
  return close(d);
}
// Mountain ridge by midpoint displacement.
function ridge(seed: number, base: number, amp: number) {
  const r = rng(seed); let pts = [base - amp * r() * 0.5, base - amp * r() * 0.5];
  for (let k = 0, rough = amp * 0.55; k < 7; k++, rough *= 0.52) {
    const next: number[] = [];
    for (let i = 0; i < pts.length - 1; i++) next.push(pts[i], (pts[i] + pts[i + 1]) / 2 + (r() - 0.5) * rough);
    next.push(pts[pts.length - 1]); pts = next;
  }
  const step = W / (pts.length - 1);
  return close(`M0 ${f(pts[0])}` + pts.map((y, i) => ` L${f(i * step)} ${f(Math.min(base + 6, Math.max(base - amp * 1.3, y)))}`).join(""));
}
// Rolling hills / waves: a sum of two sines.
function waves(seed: number, base: number, amp: number, f1: number, f2: number) {
  const r = rng(seed); const p1 = r() * 6, p2 = r() * 6; let d = "";
  for (let x = 0; x <= W; x += 20) {
    const y = base - amp * (0.5 + 0.5 * (Math.sin(x * f1 + p1) * 0.6 + Math.sin(x * f2 + p2) * 0.4));
    d += `${x === 0 ? "M" : " L"}${f(x)} ${f(y)}`;
  }
  return close(d);
}
function island(seed: number, base: number) {
  const r = rng(seed); const c = 380 + r() * 700; const w = 220 + r() * 160; const h = 30 + r() * 24; let d = "";
  for (let x = 0; x <= W; x += 20) {
    const k = Math.exp(-(((x - c) / w) ** 2)); d += `${x === 0 ? "M" : " L"}${f(x)} ${f(base - h * k)}`;
  }
  return close(d);
}

export const SILHOUETTES: Record<Silhouette, [string, string, string]> = {
  forest: [crowns(11, 175, 24, 44, 48), crowns(23, 222, 34, 64, 66), pines(37, 262, 70, 140, 62)],
  mountain: [ridge(5, 150, 120), ridge(19, 205, 110), ridge(41, 262, 70)],
  hills: [waves(3, 150, 70, 0.004, 0.011), waves(8, 205, 62, 0.006, 0.015), waves(13, 262, 44, 0.008, 0.02)],
  coast: [island(2, 170), waves(7, 215, 20, 0.014, 0.031), waves(15, 262, 24, 0.018, 0.04)],
};
