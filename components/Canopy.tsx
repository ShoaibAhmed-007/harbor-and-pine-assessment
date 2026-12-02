"use client";

import { useSyncExternalStore } from "react";
import Aurora from "./react-bits/Aurora";

// Canopy light: soft light moving through a forest canopy. A CSS gradient layer is always present (it is the whole effect when WebGL is
// unavailable, and a static image when the visitor prefers reduced motion); the React Bits Aurora (WebGL2) is added on top after mount
// so server and client render the same markup (no hydration mismatch). Only one Aurora is ever mounted at a time: the login page and
// the empty chat state use it, and it is unmounted as soon as a conversation starts. On small screens it runs with a lighter profile
// (lower pixel ratio, slower, no pointer interaction). Aurora itself pauses when the tab is hidden and honours prefers-reduced-motion.
type Mode = "css" | "full" | "light";
const noopSubscribe = () => () => {};
function readMode(): Mode {
  if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return "css";
  return window.matchMedia?.("(max-width: 767px)").matches ? "light" : "full";
}

export default function Canopy({ className = "" }: { className?: string }) {
  const mode = useSyncExternalStore(noopSubscribe, readMode, () => "css" as Mode);
  return (
    <div aria-hidden="true" className={`pointer-events-none absolute inset-0 overflow-hidden ${className}`}>
      <div className="hp-canopy-css absolute inset-0" />
      {mode !== "css" && (
        <Aurora
          colorStops={["#123D2D", "#647C56", "#1B5038"]}
          amplitude={mode === "light" ? 0.7 : 0.9} blend={0.65} speed={mode === "light" ? 0.25 : 0.35} glow={0.55} brightness={0.85}
          height={0.55} layers={mode === "light" ? 1 : 2} direction="top" opacity={0.8}
          mouseInteraction={false} intro dpr={mode === "light" ? 1 : undefined}
          className="absolute inset-0"
        />
      )}
    </div>
  );
}
