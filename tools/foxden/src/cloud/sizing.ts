/**
 * What a new environment has to be sized for, off the same manifests
 * `foxden init` measures a box against (`sizing/engine.ts`, `needsOf`): the
 * box's shared part once plus what each selected product adds at the requested
 * tier (Arctic's first meeting only, its other bots borrowing: `claimFor`),
 * never less than the largest product's floor, plus every product's
 * headroom. A product without the requested tier (only Arctic has `fleet`)
 * contributes its largest tier at or below it. The cheapest x86 server type
 * in the location that meets all three numbers wins: chosen from the live
 * catalogue, never a hardcoded name, so a lineup change is not a code change.
 */
import type { Manifest } from "../manifest/schema.ts";
import { claimFor, needsOf } from "../sizing/engine.ts";
import type { ServerType } from "./hetzner.ts";

export interface Demand {
  vcpu: number;
  ramGb: number;
  diskGb: number;
  /** product id → the tier id it was sized at. */
  tiers: Record<string, string>;
  /** Some product on it keeps its CPUs busy (`sizing.sustainedCpu`): no burstable type. */
  sustainedCpu: boolean;
}

/** `tiers` in a manifest are ascending by size; the best one at or under `wanted`. */
function tierFor(manifest: Manifest, wanted: string): Manifest["sizing"]["tiers"][number] {
  const tiers = manifest.sizing.tiers;
  const idx = tiers.findIndex((t) => t.id === wanted);
  const pick = idx === -1 ? tiers[tiers.length - 1] : tiers[idx];
  if (!pick) throw new Error(`${manifest.id}: manifest declares no sizing tiers`);
  return pick;
}

export function demandFor(manifests: readonly Manifest[], tier: string): Demand {
  const picks = manifests.map((m) => tierFor(m, tier));
  const needs = needsOf(manifests.map((m, i) => claimFor(m, picks[i]!)));
  return {
    vcpu: needs.vcpu,
    ramGb: needs.ramGb,
    diskGb: needs.diskGb + manifests.reduce((sum, m) => sum + m.sizing.headroomGb, 0),
    tiers: Object.fromEntries(manifests.map((m, i) => [m.id, picks[i]!.id])),
    sustainedCpu: manifests.some((m) => m.sizing.sustainedCpu === true),
  };
}

export interface Pick {
  type: ServerType;
  priceMonthly: number;
}

/** Cheapest non-deprecated x86 type sold in `location` that covers `demand`; null when nothing does. */
export function pickServerType(types: readonly ServerType[], demand: Demand, location: string): Pick | null {
  let best: Pick | null = null;
  for (const type of types) {
    if (type.deprecated || type.architecture !== "x86") continue;
    if (type.cores < demand.vcpu || type.memory < demand.ramGb || type.disk < demand.diskGb) continue;
    const price = type.priceMonthly(location);
    if (price === null) continue;
    if (best === null || price < best.priceMonthly) best = { type, priceMonthly: price };
  }
  return best;
}
