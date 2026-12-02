// Atmosphere presets: purely visual themes (illustrative scenery: not live weather, not a statement about any real place). The retrieval
// scope is a separate setting (lib/shared/properties.ts, components/atmosphere/useProperty.ts); each preset names the property it is offered
// with, and the selector sets both. The property names come from the SOP corpus (the property table in sops/01-guest-check-in-and-access.md,
// repeated in SOPs 04, 08 and 09); the landscape assigned to each is an illustrative design choice. To add a location, add one entry here.

import type { PropertyId } from "@/lib/shared/properties";

export type Silhouette = "forest" | "coast" | "mountain" | "hills";
export type AtmosphereIcon = "canopy" | "wave" | "leaf" | "peak" | "sun" | "dusk";

export interface AtmospherePreset {
  id: string;
  property: PropertyId;    // the retrieval property this preset is offered for (lib/shared/properties.ts); the scenery itself never affects answers
  label: string;           // shown in the selector
  short: string;           // compact label for the top bar
  mood: string;            // illustrative theme name, shown as a caption
  icon: AtmosphereIcon;
  silhouette: Silhouette;
  sky: [string, string, string];      // top, middle, horizon
  glow: string; glowOpacity: number;  // soft light source
  ray: string; rayOpacity: number;    // light rays through the canopy
  ridge: [string, string, string];    // far, middle, near silhouette layers
  fog: string; fogOpacity: number;
  mote: string; moteOpacity: number;
  aurora: [string, string, string];   // React Bits Aurora colour stops
}

export const DEFAULT_ATMOSPHERE = "canopy";

export const ATMOSPHERES: AtmospherePreset[] = [
  { id: "canopy", property: "all", label: "All properties", short: "All properties", mood: "Rainforest canopy", icon: "canopy", silhouette: "forest",
    sky: ["#08261D", "#0B3326", "#164A38"], glow: "#D9C69A", glowOpacity: 0.2, ray: "#D9C69A", rayOpacity: 0.12,
    ridge: ["#1A5340", "#0F3B2C", "#072219"], fog: "#A8BE9A", fogOpacity: 0.16, mote: "#D9C69A", moteOpacity: 0.5, aurora: ["#123D2D", "#647C56", "#1B5038"] },
  { id: "harbor-loft", property: "harbor-loft", label: "The Harbor Loft", short: "Harbor Loft", mood: "Coastal light", icon: "wave", silhouette: "coast",
    sky: ["#0A2A30", "#0F3E44", "#2A6B6A"], glow: "#BFE3D8", glowOpacity: 0.2, ray: "#CFE9E0", rayOpacity: 0.09,
    ridge: ["#2D6F6E", "#1A4F55", "#0A2D33"], fog: "#CFE3DC", fogOpacity: 0.18, mote: "#DDEFE8", moteOpacity: 0.4, aurora: ["#0F4A50", "#7FB7A8", "#1B6A66"] },
  { id: "oak-street-cottage", property: "oak-street-cottage", label: "Oak Street Cottage", short: "Oak Street", mood: "Woodland morning", icon: "leaf", silhouette: "forest",
    sky: ["#14281C", "#1E3A24", "#4A5A2E"], glow: "#F0D58C", glowOpacity: 0.28, ray: "#F0D58C", rayOpacity: 0.16,
    ridge: ["#3E5A2E", "#24401F", "#0F2415"], fog: "#E8D9A0", fogOpacity: 0.12, mote: "#F0D58C", moteOpacity: 0.6, aurora: ["#2A4A22", "#B79A62", "#3E5A2E"] },
  { id: "bellview-tower-1207", property: "bellview-tower-1207", label: "Bellview Tower 1207", short: "Bellview", mood: "Highland mist", icon: "peak", silhouette: "mountain",
    sky: ["#0C1E24", "#14303A", "#2F4F58"], glow: "#C9D8D6", glowOpacity: 0.14, ray: "#DDE8E4", rayOpacity: 0.08,
    ridge: ["#47646B", "#2A444C", "#10262C"], fog: "#D6E2E0", fogOpacity: 0.24, mote: "#E6EEEA", moteOpacity: 0.3, aurora: ["#1B3A44", "#8FAEB0", "#2A4F58"] },
  { id: "riverside-duplex-a", property: "riverside-duplex-a", label: "Riverside Duplex A", short: "Riverside A", mood: "Sunlit valley", icon: "sun", silhouette: "hills",
    sky: ["#12362A", "#235A3A", "#6F8F4A"], glow: "#FFE7A3", glowOpacity: 0.45, ray: "#FFE7A3", rayOpacity: 0.22,
    ridge: ["#5F8A4A", "#3E6B3B", "#1F4A2B"], fog: "#FFF2C8", fogOpacity: 0.14, mote: "#FFE7A3", moteOpacity: 0.6, aurora: ["#3E7A45", "#E3C877", "#5F8A4A"] },
  { id: "riverside-duplex-b", property: "riverside-duplex-b", label: "Riverside Duplex B", short: "Riverside B", mood: "Valley dusk", icon: "dusk", silhouette: "hills",
    sky: ["#0E2420", "#1D3B34", "#7A6A48"], glow: "#E2B36B", glowOpacity: 0.3, ray: "#E2B36B", rayOpacity: 0.12,
    ridge: ["#4A5B45", "#2A3E34", "#10241E"], fog: "#E8C98E", fogOpacity: 0.12, mote: "#E8C98E", moteOpacity: 0.45, aurora: ["#1D4A3E", "#C99A52", "#2F5A48"] },
];

export function getAtmosphere(id: string | null | undefined): AtmospherePreset {
  return ATMOSPHERES.find((a) => a.id === id) ?? ATMOSPHERES[0];
}
