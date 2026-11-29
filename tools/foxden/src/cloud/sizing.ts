/**
 * What a new environment has to be sized for, off the same manifests
 * `foxden init` measures a box against (`sizing/engine.ts`): the sum of each
 * selected product's claim at the requested tier, plus every product's
 * headroom. A product without the requested tier (only Arctic has `fleet`)
 * contributes its largest tier at or below it. The cheapest x86 server type
 * in the location that meets all three numbers wins: chosen from the live
 * catalogue, never a hardcoded name, so a lineup change is not a code change.
 */
import type { Manifest } from "../manifest/schema.ts";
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
  const demand: Demand = { vcpu: 0, ramGb: 0, diskGb: 0, tiers: {}, sustainedCpu: false };
  for (const m of manifests) {
    const t = tierFor(m, tier);
    demand.vcpu += t.vcpu;
    demand.ramGb += t.ramGb;
    demand.diskGb += t.diskGb + m.sizing.headroomGb;
    demand.tiers[m.id] = t.id;
    if (m.sizing.sustainedCpu === true) demand.sustainedCpu = true;
  }
  return demand;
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
