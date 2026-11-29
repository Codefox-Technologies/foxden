/** Arctic-only choices. Resource floors stay in manifests/recall.yaml. */
export const ARCTIC_PRESETS = [
  { id: "starter", label: "Starter", tier: "baseline", type: "cx23", meetings: 1 },
  { id: "standard", label: "Standard", tier: "personal", type: "cx33", meetings: 2 },
  { id: "team", label: "Team", tier: "fleet", type: "cx43", meetings: 4 },
  { id: "enterprise", label: "Enterprise", tier: "personal", type: "ccx23", meetings: 2 },
  { id: "enterprise-team", label: "Enterprise team", tier: "fleet", type: "ccx33", meetings: 4 },
  { id: "advanced", label: "Advanced (unvalidated)", tier: "fleet-8", type: "cx53", meetings: 8 },
] as const;
export type ArcticPreset = typeof ARCTIC_PRESETS[number];
export function arcticPreset(id: string): ArcticPreset | undefined {
  return ARCTIC_PRESETS.find((p) => p.id === id);
}
export const ARCTIC_CAPACITY_NOTE = "Arctic only, x86-64. Meeting counts are configuration targets, not measured guarantees. Shared CPU can slow under contention; eight concurrent meetings need load validation. Suite products need separate sizing.";
