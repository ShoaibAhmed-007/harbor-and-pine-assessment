"use client";

import { useEffect, useRef, useState, useSyncExternalStore, type CSSProperties } from "react";
import Aurora from "../react-bits/Aurora";
import { ATMOSPHERES, getAtmosphere } from "@/lib/ui/atmospheres";
import { SILHOUETTES } from "./silhouettes";

// The living background. Layers, back to front: sky gradient, light source, React Bits Aurora (the only WebGL effect, an atmospheric
// light layer), light rays, three landscape silhouettes with drifting fog between them, and a few slow motes. Everything is driven by
// CSS custom properties registered with @property, so changing the atmosphere cross-fades colours and intensities (globals.css).
// Aurora's colours are tweened here. The CSS layers are the full effect when WebGL is unavailable, on low-power devices and when the
// visitor prefers reduced motion. `calm` (a conversation is open) dims and slows everything so reading is never competing with it.

type Mode = "css" | "full" | "light";
const noopSubscribe = () => () => {};
function readMode(): Mode {
  if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return "css";
  const lowPower = (navigator.hardwareConcurrency ?? 8) <= 2;
  if (lowPower) return "css";
  return window.matchMedia?.("(max-width: 767px)").matches ? "light" : "full";
}

const hex = (h: string) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
const toHex = (c: number[]) => "#" + c.map((v) => Math.round(v).toString(16).padStart(2, "0")).join("");
function mix(a: string, b: string, t: number) { const x = hex(a), y = hex(b); return toHex(x.map((v, i) => v + (y[i] - v) * t)); }

// Eases Aurora's colour stops towards the target over `ms`, so switching atmosphere never snaps.
function useTweenedStops(target: string[], ms: number): string[] {
  const [stops, setStops] = useState(target);
  const cur = useRef(target);
  const key = target.join();
  useEffect(() => {
    const from = cur.current, to = target;
    let raf = 0; const t0 = performance.now();
    const step = (now: number) => {
      const p = Math.min(1, (now - t0) / ms), e = p * p * (3 - 2 * p);
      const next = to.map((c, i) => mix(from[i] ?? c, c, e));
      cur.current = next; setStops(next);
      if (p < 1) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, ms]);
  return stops;
}

const MOTES = Array.from({ length: 14 }, (_, i) => ({
  left: (i * 37 + 11) % 97, size: 2 + (i % 3), dur: 34 + ((i * 7) % 22), delay: -((i * 5) % 30),
}));
const FOG = [
  { top: "6%", h: "30%", w: "95vw", dur: 120, from: "-20vw", to: "18vw", o: 0.55 },
  { top: "24%", h: "34%", w: "80vw", dur: 95, from: "20vw", to: "-18vw", o: 0.75 },
  { top: "50%", h: "30%", w: "100vw", dur: 105, from: "-14vw", to: "14vw", o: 0.85 },
  { top: "68%", h: "28%", w: "90vw", dur: 80, from: "10vw", to: "-16vw", o: 1 },
];
const LAYERS = [{ h: "40%", drift: 150 }, { h: "31%", drift: 115 }, { h: "23%", drift: 85 }];

export default function Atmosphere({ id, calm = false, className = "" }: { id: string; calm?: boolean; className?: string }) {
  const p = getAtmosphere(id);
  const mode = useSyncExternalStore(noopSubscribe, readMode, () => "css" as Mode);
  const stops = useTweenedStops(p.aurora, 1400);
  useEffect(() => {
    const el = document.documentElement;
    const sync = () => { el.dataset.hidden = document.hidden ? "true" : "false"; };
    sync(); document.addEventListener("visibilitychange", sync);
    return () => document.removeEventListener("visibilitychange", sync);
  }, []);
  const vars = {
    "--a-sky0": p.sky[0], "--a-sky1": p.sky[1], "--a-sky2": p.sky[2], "--a-glow": p.glow, "--a-glow-o": p.glowOpacity,
    "--a-ray": p.ray, "--a-ray-o": p.rayOpacity, "--a-r0": p.ridge[0], "--a-r1": p.ridge[1], "--a-r2": p.ridge[2],
    "--a-fog": p.fog, "--a-fog-o": p.fogOpacity, "--a-mote": p.mote, "--a-mote-o": p.moteOpacity,
  } as CSSProperties;

  return (
    <div aria-hidden="true" data-atmosphere={p.id} data-calm={calm ? "true" : "false"} style={vars} className={`hp-atm pointer-events-none absolute inset-0 overflow-hidden ${className}`}>
      <div className="hp-atm-glow absolute inset-0" />
      {mode !== "css" && (
        <div className="hp-atm-aurora absolute inset-x-0 top-0 h-[70%]">
          <Aurora colorStops={stops} amplitude={mode === "light" ? 0.7 : 0.9} blend={0.7} speed={calm ? 0.18 : mode === "light" ? 0.25 : 0.35}
            glow={0.5} brightness={0.8} height={0.6} layers={mode === "light" ? 1 : 2} direction="top" opacity={0.85}
            mouseInteraction={false} intro dpr={mode === "light" ? 1 : undefined} className="absolute inset-0" />
        </div>
      )}
      <div className="hp-atm-rays absolute inset-0" />
      {/* fog behind and between the silhouettes */}
      {FOG.slice(0, 2).map((g, i) => <div key={`f${i}`} className="hp-atm-fog" style={{ top: g.top, height: g.h, width: g.w, "--from": g.from, "--to": g.to, "--dur": `${g.dur}s`, "--k": g.o } as CSSProperties} />)}
      {LAYERS.map((layer, li) => (
        <div key={li}>
          {li === 1 && <div className="hp-atm-fog" style={{ top: FOG[2].top, height: FOG[2].h, width: FOG[2].w, "--from": FOG[2].from, "--to": FOG[2].to, "--dur": `${FOG[2].dur}s`, "--k": FOG[2].o } as CSSProperties} />}
          {li === 2 && <div className="hp-atm-fog" style={{ top: FOG[3].top, height: FOG[3].h, width: FOG[3].w, "--from": FOG[3].from, "--to": FOG[3].to, "--dur": `${FOG[3].dur}s`, "--k": FOG[3].o } as CSSProperties} />}
          {ATMOSPHERES.map((a) => a.silhouette).filter((s, i, arr) => arr.indexOf(s) === i).map((s) => (
            <svg key={s} viewBox="0 0 1600 300" preserveAspectRatio="none" data-on={p.silhouette === s ? "true" : "false"} className="hp-atm-sil"
              style={{ height: layer.h, "--drift": `${layer.drift}s`, "--fill": `var(--a-r${li})`, animationDelay: `${-li * 17}s` } as CSSProperties}>
              <path d={SILHOUETTES[s][li]} style={{ fill: "var(--fill)" }} />
            </svg>
          ))}
        </div>
      ))}
      <div className="hp-atm-motes absolute inset-0">
        {MOTES.map((m, i) => <span key={i} style={{ left: `${m.left}%`, width: m.size, height: m.size, animationDuration: `${m.dur}s`, animationDelay: `${m.delay}s` }} />)}
      </div>
      <div className="hp-atm-vignette absolute inset-0" />
    </div>
  );
}
