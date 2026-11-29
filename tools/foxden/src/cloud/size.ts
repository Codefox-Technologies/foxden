/**
 * Which server to rent on a provider, from what will run on it. The demand is
 * the manifests' own (`demandFor`: each product's tier, plus its headroom);
 * this file turns it into a type name and a disk size the box will actually
 * pass `foxden init`'s sizing gate on: which measures what the box *reports*,
 * not what the price page says.
 *
 * Two corrections between the two, both conservative:
 *   - RAM is compared nominal-to-nominal: a "4 GB" server reports ~3.7 GiB,
 *     and the sizing engine allows for exactly that (`RAM_RESERVE_ALLOWANCE`).
 *   - Disk is what `df` will say is free on /opt after the filesystem's own
 *     reserve (ext4 keeps 5% back) and the OS have taken their share: so the
 *     disk rented is the demand plus 6% plus 8 GB, rounded up to 10.
 */
import type { Demand } from "./sizing.ts";
import type { CloudProvider, InstanceType } from "./providers/types.ts";

/** The boot disk to ask for (or the least a type's own disk must be), GB. */
export function diskFor(demand: Pick<Demand, "diskGb">, minDiskGb = 0): number {
  const wanted = Math.ceil((demand.diskGb * 1.06 + 8) / 10) * 10;
  return Math.max(wanted, minDiskGb);
}

export interface Sized {
  type: InstanceType;
  diskGb: number;
  /** About this many USD a month: the type, plus a separately sized disk and a separately billed address. */
  estimateMonthlyUsd: number;
}

/** What `type` costs a month in `region` (its price factor applied; with none, its cheapest region), with a disk of `diskGb` where that is extra. */
export function estimate(provider: Pick<CloudProvider, "pricing" | "regions">, type: InstanceType, diskGb: number, region?: string): number {
  // With no region named, the price is the cheapest anywhere the type is sold, as `pickType` promises.
  const factors = provider.regions.filter((r) => (region === undefined ? soldIn(type, r.id) : r.id === region)).map((r) => r.priceFactor ?? 1);
  const factor = factors.length > 0 ? Math.min(...factors) : 1;
  const disk = type.includedDiskGb === null ? diskGb * (provider.pricing.diskPerGbMonthUsd ?? 0) : 0;
  return Math.round(((type.priceMonthlyUsd + disk) * factor + provider.pricing.staticIpMonthlyUsd) * 100) / 100;
}

/** Is `type` sold in `region`? With no region, anywhere at all is enough. */
function soldIn(type: InstanceType, region: string | undefined): boolean {
  return region === undefined || type.regions === undefined || type.regions.includes(region);
}

type Catalogue = Pick<CloudProvider, "types" | "pricing" | "minDiskGb" | "regions">;

/** What a type has to cover; `sustainedCpu` rules out burstable types. */
export type Need = Pick<Demand, "vcpu" | "ramGb" | "diskGb"> & { sustainedCpu?: boolean };

/** Every type on the provider that covers `demand` (in `region`, when one is named), cheapest first by the whole estimate. */
export function typesThatFit(provider: Catalogue, demand: Need, region?: string): Sized[] {
  const diskGb = diskFor(demand, provider.minDiskGb);
  return provider.types
    .filter((t) => !t.explicitOnly && soldIn(t, region))
    .filter((t) => !(demand.sustainedCpu === true && t.cpu === "burstable"))
    .filter((t) => t.vcpu >= demand.vcpu && t.ramGb >= demand.ramGb && (t.includedDiskGb === null || t.includedDiskGb >= diskGb))
    .map((type) => ({ type, diskGb: type.includedDiskGb ?? diskGb, estimateMonthlyUsd: estimate(provider, type, diskGb, region) }))
    .sort((a, b) => a.estimateMonthlyUsd - b.estimateMonthlyUsd || a.type.vcpu - b.type.vcpu);
}

/** The cheapest type that fits: in `region`, or (with none named) the cheapest anywhere; null when nothing is big enough. */
export function pickType(provider: Catalogue, demand: Need, region?: string): Sized | null {
  return typesThatFit(provider, demand, region)[0] ?? null;
}

/** A type the operator named (`--type`), sized the same way; null when the provider has no such type, or not in `region`. */
export function namedType(provider: Catalogue, name: string, demand: Pick<Demand, "diskGb">, region?: string): Sized | null {
  const type = provider.types.find((t) => t.name === name);
  if (type === undefined || !soldIn(type, region)) return null;
  const diskGb = diskFor(demand, provider.minDiskGb);
  return { type, diskGb: type.includedDiskGb ?? diskGb, estimateMonthlyUsd: estimate(provider, type, diskGb, region) };
}

/** `about $24/month`: whole dollars past ten, cents below; always an estimate, and said so. */
export function formatUsd(amount: number): string {
  return amount >= 10 ? `about $${Math.round(amount)}/month` : `about $${amount.toFixed(2)}/month`;
}
