/** The co-tenancy sizing engine (Phase 2): given one box's resources and a selection of manifests, say whether the box
 * can carry it. The PRD rule, verbatim law: REFUSE below the sizing floor, WARN inside the headroom band
 * (`manifest.sizing.headroomGb` of disk above the floor), PROCEED above. Co-tenancy is a running subtraction, and what
 * is subtracted is what each product ADDS: a box's shared part (the OS, Docker, the one Postgres server, the one
 * updater, the ingress and the headroom; `manifests/_box.yaml`) is reserved once, then each product takes its tier's
 * `adds` from what is left (only its first tier's CPU and RAM where it admits its work live: `claimFor`). A product is also held to its own floor against the whole box, the check `doctor` makes, so
 * `init` never accepts a box `doctor` would refuse. One product alone is judged exactly by its floor, because every
 * floor covers the shared part plus its `adds` (tests/unit/sizing.test.ts).
 * Pure: no runner and no fs (the shared part is `_box.yaml`, embedded in the binary). `null` facts (a box that would not answer `nproc`) disable judgment rather
 * than fake it: "fit" at the smallest tier, with doctor's sizing check the on-box gate. */

import { BOX_SHARED } from "../manifest/load.ts";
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

export interface Resources {
  vcpu: number;
  ramGb: number;
  diskGb: number;
}

export interface TierClaim extends Resources {
  id: string;
  /** What the product takes beside another one, the box's shared part aside (manifest `sizing.tiers[].adds`). */
  adds: Resources;
}

/** What every box carries once (`manifests/_box.yaml`). */
export { BOX_SHARED };

export interface ProductAssessment {
  id: string;
  name: string;
  /** The tier this product would claim: the largest whose floor the box meets and whose `adds` fit in what is left,
   * else the smallest (the floor); its `adds` as `claimFor` reserves them. */
  tier: TierClaim;
  verdict: Verdict;
  /** refuse only: what the box lacks for the FLOOR tier, its floor or its `adds`, whichever is short more; zero-clamped. */
  shortfall?: { vcpu: number; ramGb: number; diskGb: number };
  /** headroom-warn only: disk left above the floor, in GB (< headroomGb). */
  diskLeftGb?: number;
}

export interface SelectionAssessment {
  products: ProductAssessment[];
  /** What the selection needs of the box (`needsOf`): the shared part once plus every claimed tier's `adds`, never less
   * than the largest claimed floor; vCPU in whole cores. */
  totals: { vcpu: number; ramGb: number; diskGb: number };
  /** Worst per-product verdict: refuse > headroom-warn > fit. */
  verdict: Verdict;
}

const RANK: Record<Verdict, number> = { fit: 0, "headroom-warn": 1, refuse: 2 };

export function smallestTier(manifest: Manifest): TierClaim {
  return [...manifest.sizing.tiers].sort((a, b) => a.vcpu - b.vcpu)[0]!;
}

/** What a tier claims beside other products. A product with `sizing.liveAdmission` (Arctic, whose app starts a meeting
 * only when the box has the memory and CPU free right then: products/arctic/lib/bot/admission.ts) reserves its smallest
 * tier's CPU and RAM, its first meeting, and borrows the rest from the box as the others leave it idle; the larger tier
 * is then a ceiling, still held to its floor against the whole box. Disk is never borrowed. Alone this changes nothing:
 * the floor covers the shared part plus any tier's `adds`. */
export function claimFor(manifest: Manifest, tier: TierClaim): TierClaim {
  if (manifest.sizing.liveAdmission !== true) return tier;
  const first = smallestTier(manifest);
  return { ...tier, adds: { vcpu: first.adds.vcpu, ramGb: first.adds.ramGb, diskGb: tier.adds.diskGb } };
}

/** What a set of claimed tiers needs of one box: the shared part once plus each tier's `adds`, and never less than
 * the largest floor among them (a box carrying several products must still carry each one alone). vCPU is rounded
 * up to whole cores, the unit a server is sold in; for one product this is its floor. */
export function needsOf(tiers: readonly TierClaim[], shared: Resources = BOX_SHARED): Resources {
  if (tiers.length === 0) return { vcpu: 0, ramGb: 0, diskGb: 0 };
  const sum = (key: keyof Resources) => tiers.reduce((total, t) => total + t.adds[key], shared[key]);
  const floor = (key: keyof Resources) => Math.max(0, ...tiers.map((t) => t[key]));
  const need = (key: keyof Resources) => Math.max(sum(key), floor(key));
  return { vcpu: Math.ceil(need("vcpu") - EPSILON), ramGb: round1(need("ramGb")), diskGb: round1(need("diskGb")) };
}

/** Float slack, so 4.02 - 2.0 meeting 2.02 never turns on the fifteenth decimal. */
const EPSILON = 1e-9;
const round1 = (n: number) => Math.round(n * 10) / 10;

interface KnownBox {
  vcpu: number;
  ramGb: number;
  freeDiskGb: number;
}

const meets = (have: KnownBox, need: Resources) =>
  have.vcpu >= need.vcpu - EPSILON && have.ramGb >= need.ramGb - EPSILON && have.freeDiskGb >= need.diskGb - EPSILON;

const less = (have: BoxResources, take: Resources): BoxResources => ({
  vcpu: have.vcpu === null ? null : have.vcpu - take.vcpu,
  ramGb: have.ramGb === null ? null : have.ramGb - take.ramGb,
  freeDiskGb: have.freeDiskGb === null ? null : have.freeDiskGb - take.diskGb,
});

/** One product judged against a box, as `free` and `df` measured it. */
export function assessProduct(manifest: Manifest, box: BoxResources): ProductAssessment {
  const whole = nominal(box);
  return judge(manifest, whole, less(whole, BOX_SHARED));
}

/** One product against the whole box (its floor) and against what the box's shared part and the products before it
 * left (its `adds`), RAM already nominal. Alone, `left` is the whole box less the shared part, which the floor covers,
 * so the floor decides. */
function judge(manifest: Manifest, whole: BoxResources, left: BoxResources): ProductAssessment {
  const floor = smallestTier(manifest);
  const base = { id: manifest.id, name: manifest.name };

  if (whole.vcpu === null || whole.ramGb === null || whole.freeDiskGb === null ||
      left.vcpu === null || left.ramGb === null || left.freeDiskGb === null) {
    // Unknown box: no judgment. doctor's sizing check is the on-box gate.
    return { ...base, tier: floor, verdict: "fit" };
  }
  const box: KnownBox = { vcpu: whole.vcpu, ramGb: whole.ramGb, freeDiskGb: whole.freeDiskGb };
  const rest: KnownBox = { vcpu: left.vcpu, ramGb: left.ramGb, freeDiskGb: left.freeDiskGb };
  const fits = (t: TierClaim) => meets(box, t) && meets(rest, claimFor(manifest, t).adds);

  if (!fits(floor)) {
    const short = (have: number, need: number) => Math.max(0, need - have);
    return {
      ...base,
      tier: floor,
      verdict: "refuse",
      shortfall: {
        vcpu: Math.max(short(box.vcpu, floor.vcpu), short(rest.vcpu, floor.adds.vcpu)),
        ramGb: Math.max(short(box.ramGb, floor.ramGb), short(rest.ramGb, floor.adds.ramGb)),
        diskGb: Math.max(short(box.freeDiskGb, floor.diskGb), short(rest.freeDiskGb, floor.adds.diskGb)),
      },
    };
  }

  const tier = claimFor(manifest, [...manifest.sizing.tiers].sort((a, b) => a.vcpu - b.vcpu).filter(fits).at(-1)!);
  const diskLeftGb = Math.min(box.freeDiskGb - tier.diskGb, rest.freeDiskGb - tier.adds.diskGb);
  if (diskLeftGb < manifest.sizing.headroomGb) {
    return { ...base, tier, verdict: "headroom-warn", diskLeftGb };
  }
  return { ...base, tier, verdict: "fit" };
}

/** The whole selection in order: the box's shared part is reserved once, then each product is judged against what
 * the earlier ones left and takes its tier's `adds`. A refused product still takes its floor's `adds`, so later ones
 * are judged honestly rather than rosily. `shared` is what the box still has to find room for: `combinedCapacity`
 * passes no disk for it once a product is installed, since the shared part is already on the disk. */
export function assessSelection(manifests: readonly Manifest[], box: BoxResources, shared: Resources = BOX_SHARED): SelectionAssessment {
  const whole = nominal(box);
  let left = less(whole, shared);
  const products: ProductAssessment[] = [];

  for (const manifest of manifests) {
    const assessment = judge(manifest, whole, left);
    products.push(assessment);
    left = less(left, assessment.tier.adds);
  }

  const verdict = products.reduce<Verdict>(
    (worst, p) => (RANK[p.verdict] > RANK[worst] ? p.verdict : worst),
    "fit",
  );
  return { products, totals: needsOf(products.map((p) => p.tier), shared), verdict };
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
  // Whole cores and whole GB, rounded up: a box is never short of "0 more GB".
  if (s.vcpu > EPSILON) needs.push(`${Math.ceil(s.vcpu - EPSILON)} more vCPU`);
  if (s.ramGb > EPSILON) needs.push(`${Math.ceil(s.ramGb - EPSILON)} more GB RAM`);
  if (s.diskGb > EPSILON) needs.push(`${Math.ceil(s.diskGb - EPSILON)} more GB disk`);
  return `${fail} needs ${needs.join(", ") || "more resources"}`;
}
