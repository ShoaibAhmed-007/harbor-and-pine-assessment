// The canonical property list for property-scoped answers. Names are the properties the SOPs themselves list (the "Property" table in
// sops/01-guest-check-in-and-access.md, repeated in SOPs 04, 08 and 09); tests/unit/property-scope.test.ts checks every name against the
// real corpus. `id` is the wire value of the chat request's `property` field. "all" is the default and means no property scope.
// This is retrieval scope only and is deliberately separate from the visual atmosphere (lib/ui/atmospheres.ts).
export const ALL_PROPERTIES = "all" as const;

export const PROPERTIES = [
  { id: ALL_PROPERTIES, name: "All properties" },
  { id: "harbor-loft", name: "The Harbor Loft" },
  { id: "oak-street-cottage", name: "Oak Street Cottage" },
  { id: "bellview-tower-1207", name: "Bellview Tower 1207" },
  { id: "riverside-duplex-a", name: "Riverside Duplex A" },
  { id: "riverside-duplex-b", name: "Riverside Duplex B" },
] as const;

export type PropertyId = (typeof PROPERTIES)[number]["id"];
export const PROPERTY_IDS = PROPERTIES.map((p) => p.id) as unknown as [PropertyId, ...PropertyId[]];

export function propertyById(id: string | null | undefined): (typeof PROPERTIES)[number] | undefined {
  return PROPERTIES.find((p) => p.id === id);
}
export function isScopedProperty(id: string | null | undefined): id is Exclude<PropertyId, "all"> {
  return !!id && id !== ALL_PROPERTIES && !!propertyById(id);
}
