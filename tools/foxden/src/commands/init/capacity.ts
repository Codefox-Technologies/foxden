import { effectiveValue } from "../../env/parse.ts";
import type { Manifest } from "../../manifest/schema.ts";
import { assessProduct, assessSelection, nominalRamGb, RAM_RESERVE_ALLOWANCE, smallestTier, type BoxResources, type SelectionAssessment } from "../../sizing/engine.ts";

/** Existing deployments keep their overlay. A new large box does not opt into eight bots. */
export function installCapacity(manifest: Manifest, box: BoxResources, envValues: Record<string, string>, envExists: boolean, requested?: string): { tier: string } | { error: string } {
  const detected = assessProduct(manifest, box).tier.id;
  if (manifest.id !== "recall") return requested ? { error: "--tier is only supported for an Arctic-only installation" } : { tier: detected };
  const existing = manifest.stack.overlays.find((o) => effectiveValue(envValues.COMPOSE_FILE ?? "").split(":").map((f) => f.trim()).some((f) => f === o.file || f.endsWith(`/${o.file}`)))?.appliesWhen.tier ?? "fleet";
  if (envExists && requested && requested !== existing) return { error: "This Arctic installation already has a different capacity. Change its Compose overlay deliberately with Foxden config; init will not resize a running fleet." };
  const chosen = requested ?? (envExists ? existing : detected === "fleet-8" ? "fleet" : detected);
  const tier = manifest.sizing.tiers.find((t) => t.id === chosen);
  if (!tier) return { error: `Unknown Arctic tier: choose ${manifest.sizing.tiers.map((t) => t.id).join(", ")}` };
  if (requested && (box.vcpu === null || box.ramGb === null || box.freeDiskGb === null || box.vcpu < tier.vcpu || nominalRamGb(box.ramGb) < tier.ramGb || box.freeDiskGb < tier.diskGb)) {
    return { error: `This server has not passed the ${chosen} resource requirements. Run foxden doctor before installing this capacity.` };
  }
  return { tier: chosen };
}

/** Reserve every sibling's manifest floor before choosing Arctic's bot tier.
 * Existing Arctic keeps its recorded capacity, and a new box never opts into
 * eight bots merely because extra hardware is available. */
export function combinedCapacity(
  manifests: readonly Manifest[], box: BoxResources, installedArctic?: Record<string, string>, installedIds: readonly string[] = [],
): SelectionAssessment {
  const arctic = manifests.find((m) => m.id === "recall");
  // `freeDiskGb` is space still available, not the volume's total capacity.
  // Existing data already occupies disk; reserve its manifest headroom only.
  const diskClaims = (m: Manifest): Manifest => installedIds.includes(m.id)
    ? { ...m, sizing: { ...m.sizing, headroomGb: 0, tiers: m.sizing.tiers.map((t) => ({ ...t, diskGb: m.sizing.headroomGb })) } } : m;
  if (!arctic) return assessSelection(manifests.map(diskClaims), box);
  if (box.vcpu === null || box.ramGb === null || box.freeDiskGb === null) {
    throw new Error("Combined Arctic installation requires measured CPU, RAM and free disk before planning.");
  }
  const reserved = manifests.filter((m) => m.id !== "recall").map(diskClaims).map(smallestTier)
    .reduce((sum, tier) => ({ vcpu: sum.vcpu + tier.vcpu, ramGb: sum.ramGb + tier.ramGb, diskGb: sum.diskGb + tier.diskGb }),
      { vcpu: 0, ramGb: 0, diskGb: 0 });
  const remaining = {
    vcpu: box.vcpu - reserved.vcpu,
    ramGb: (nominalRamGb(box.ramGb) - reserved.ramGb) * (1 - RAM_RESERVE_ALLOWANCE),
    freeDiskGb: box.freeDiskGb - reserved.diskGb,
  };
  if (installedArctic) {
    const recorded = effectiveValue(installedArctic.COMPOSE_FILE ?? "").split(":").map((f) => f.trim()).filter(Boolean);
    const names = [...arctic.stack.composeFiles, ...arctic.stack.overlays.map((o) => o.file)];
    const matches = (file: string, name: string) => file === name || file.endsWith(`/${name}`);
    const overlays = arctic.stack.overlays.filter((o) => recorded.some((f) => matches(f, o.file)));
    if (!arctic.stack.composeFiles.every((name) => recorded.some((f) => matches(f, name))) ||
        recorded.some((f) => !names.some((name) => matches(f, name))) || overlays.length > 1) {
      throw new Error("Arctic's recorded Compose files do not identify one supported capacity. Reconcile COMPOSE_FILE before changing this installation.");
    }
  }
  const capacity = installCapacity(arctic, remaining, installedArctic ?? {}, installedArctic !== undefined);
  if ("error" in capacity) throw new Error(capacity.error);
  const tier = arctic.sizing.tiers.find((t) => t.id === capacity.tier)!;
  return assessSelection(manifests.map((m) => diskClaims(m.id === "recall"
    ? { ...m, sizing: { ...m.sizing, tiers: [tier] } } : m)), box);
}
