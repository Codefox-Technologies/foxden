/** The co-tenancy sizing engine (Phase 2): given one box's resources and a selection of manifests, say whether the box
 * can carry it. The PRD rule, verbatim law: REFUSE below the sizing floor, WARN inside the headroom band
 * (`manifest.sizing.headroomGb` of disk above the floor), PROCEED above. Co-tenancy is a running subtraction.
 * Pure: no runner, fs or manifest loading. `null` facts (a box that would not answer `nproc`) disable judgment rather
 * than fake it: "fit" at the smallest tier, with doctor's sizing check the on-box gate. */

import type { Manifest } from "../manifest/schema.ts";

/** `ramGb`/`diskGb` are 1024³ bytes: what `free -b` and `df -B1` report, divided once here so everything agrees. */
export const BYTES_PER_GB = 1024 ** 3;

/** Share of a box's nominal RAM the kernel keeps for itself before `free` sees it: a "4 GB" server reports
 * 3.7 GB and is a 4 GB server. 8% covers that; a 3.5 GB box is still below a 4 GB tier. Doctor's sizing row
 * and this engine use the one figure, so `init` never refuses a box `doctor` passes. */
export const RAM_RESERVE_ALLOWANCE = 0.08;

/** The nominal RAM a measured figure stands for: applied once per box, never per product. */
export function nominalRamGb(measuredGb: number): number {
  return measuredGb / (1 - RAM_RESERVE_ALLOWANCE);
}

function nominal(box: BoxResources): BoxResources {
  return { ...box, ramGb: box.ramGb === null ? null : nominalRamGb(box.ramGb) };
}

export interface BoxResources {

  vcpu: number | null;
  ramGb: number | null;
  freeDiskGb: number | null;
}

export type Verdict = "fit" | "headroom-warn" | "refuse";

export interface TierClaim {
  id: string;
  vcpu: number;
  ramGb: number;
  diskGb: number;
}

export interface ProductAssessment {
  id: string;
  name: string;
  /** The tier this product would claim: the largest the remaining resources meet, else the smallest (the floor). */
  tier: TierClaim;
  verdict: Verdict;
  /** refuse only: what the box lacks vs the FLOOR tier, zero-clamped. */
  shortfall?: { vcpu: number; ramGb: number; diskGb: number };
  /** headroom-warn only: disk left above the floor, in GB (< headroomGb). */
  diskLeftGb?: number;
}

export interface SelectionAssessment {
  products: ProductAssessment[];
  /** Sum of every product's claimed tier. */
  totals: { vcpu: number; ramGb: number; diskGb: number };
  /** Worst per-product verdict: refuse > headroom-warn > fit. */
  verdict: Verdict;
}

const RANK: Record<Verdict, number> = { fit: 0, "headroom-warn": 1, refuse: 2 };

export function smallestTier(manifest: Manifest): TierClaim {
  return [...manifest.sizing.tiers].sort((a, b) => a.vcpu - b.vcpu)[0]!;
}

/** The largest tier `remaining` fully meets, else the smallest: it picks, never gates (doctor's sizing check
 * refuses below the floor). `init` applies it to the whole box for the overlay, the engine to what is LEFT. */
export function tierFor(manifest: Manifest, remaining: BoxResources): TierClaim {
  const tiers = [...manifest.sizing.tiers].sort((a, b) => a.vcpu - b.vcpu);
  const { vcpu, ramGb, freeDiskGb } = remaining;
  if (vcpu === null || ramGb === null || freeDiskGb === null) return tiers[0]!;
  return tiers.filter((t) => vcpu >= t.vcpu && ramGb >= t.ramGb && freeDiskGb >= t.diskGb).at(-1) ?? tiers[0]!;
}

/** One product judged against a box, as `free` and `df` measured it. */
export function assessProduct(manifest: Manifest, box: BoxResources): ProductAssessment {
  return judge(manifest, nominal(box));
}

/** One product against what remains of a box, its RAM already nominal. */
function judge(manifest: Manifest, remaining: BoxResources): ProductAssessment {
  const floor = smallestTier(manifest);
  const base = { id: manifest.id, name: manifest.name };

  if (remaining.vcpu === null || remaining.ramGb === null || remaining.freeDiskGb === null) {
    // Unknown box: no judgment. doctor's sizing check is the on-box gate.
    return { ...base, tier: floor, verdict: "fit" };
  }

  const meetsFloor =
    remaining.vcpu >= floor.vcpu && remaining.ramGb >= floor.ramGb && remaining.freeDiskGb >= floor.diskGb;

  if (!meetsFloor) {
    return {
      ...base,
      tier: floor,
      verdict: "refuse",
      shortfall: {
        vcpu: Math.max(0, floor.vcpu - remaining.vcpu),
        ramGb: Math.max(0, floor.ramGb - remaining.ramGb),
        diskGb: Math.max(0, floor.diskGb - remaining.freeDiskGb),
      },
    };
  }

  const tier = tierFor(manifest, remaining);
  const diskLeftGb = remaining.freeDiskGb - tier.diskGb;
  if (diskLeftGb < manifest.sizing.headroomGb) {
    return { ...base, tier, verdict: "headroom-warn", diskLeftGb };
  }
  return { ...base, tier, verdict: "fit" };
}

/** The whole selection in order: each product is assessed against what the earlier ones left, then claims its tier.
 * A refused product still claims its floor tier, so later ones are judged honestly rather than rosily. */
export function assessSelection(manifests: readonly Manifest[], box: BoxResources): SelectionAssessment {
  let remaining: BoxResources = nominal(box);
  const products: ProductAssessment[] = [];
  const totals = { vcpu: 0, ramGb: 0, diskGb: 0 };

  for (const manifest of manifests) {
    const assessment = judge(manifest, remaining);
    products.push(assessment);
    totals.vcpu += assessment.tier.vcpu;
    totals.ramGb += assessment.tier.ramGb;
    totals.diskGb += assessment.tier.diskGb;
    remaining = {
      vcpu: remaining.vcpu === null ? null : remaining.vcpu - assessment.tier.vcpu,
      ramGb: remaining.ramGb === null ? null : remaining.ramGb - assessment.tier.ramGb,
      freeDiskGb: remaining.freeDiskGb === null ? null : remaining.freeDiskGb - assessment.tier.diskGb,
    };
  }

  const verdict = products.reduce<Verdict>(
    (worst, p) => (RANK[p.verdict] > RANK[worst] ? p.verdict : worst),
    "fit",
  );
  return { products, totals, verdict };
}

/** The catalog row's fit suffix: `✓ fits`, `⚠ fits, X GB headroom`, or `✗ needs N more vcpu/GB…`. */
export function fitLabel(a: ProductAssessment, unicode = true): string {
  const [ok, warn, fail] = unicode ? ["✓", "⚠", "✗"] : ["OK", "!!", "XX"];
  if (a.verdict === "fit") return `${ok} fits`;
  if (a.verdict === "headroom-warn") {
    return `${warn} fits (${a.diskLeftGb!.toFixed(1)} GB headroom)`;
  }
  const needs: string[] = [];
  const s = a.shortfall!;
  if (s.vcpu > 0) needs.push(`${s.vcpu} more vCPU`);
  if (s.ramGb > 0) needs.push(`${s.ramGb.toFixed(0)} more GB RAM`);
  if (s.diskGb > 0) needs.push(`${s.diskGb.toFixed(0)} more GB disk`);
  return `${fail} needs ${needs.join(", ") || "more resources"}`;
}
