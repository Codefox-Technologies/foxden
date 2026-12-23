import { effectiveValue, readEnvValues } from "../../env/parse.ts";
import { loadManifest } from "../../manifest/load.ts";
import type { Manifest } from "../../manifest/schema.ts";
import type { FsPort } from "../../ports/fs.ts";
import { installedProducts, locateInstall } from "../resolve-product.ts";
import { assessProduct, assessSelection, BOX_SHARED, claimFor, nominalRamGb, type BoxResources, type SelectionAssessment } from "../../sizing/engine.ts";

/** Existing deployments keep their overlay. A new large box does not opt into eight bots. */
export function installCapacity(manifest: Manifest, box: BoxResources, envValues: Record<string, string>, envExists: boolean, requested?: string, fits?: string): { tier: string } | { error: string } {
  // `fits`: the tier a combined selection leaves room for (`combinedCapacity`); alone, the box's own best tier.
  const detected = fits ?? assessProduct(manifest, box).tier.id;
  if (manifest.id !== "recall") return requested ? { error: "--tier is only supported for an Arctic-only installation" } : { tier: detected };
  const existing = manifest.stack.overlays.find((o) => effectiveValue(envValues.COMPOSE_FILE ?? "").split(":").map((f) => f.trim()).some((f) => f === o.file || f.endsWith(`/${o.file}`)))?.appliesWhen.tier ?? "fleet";
  if (envExists && requested && requested !== existing) return { error: "This Arctic installation already has a different capacity. Change its Compose overlay deliberately with Foxden config; init will not resize a running fleet." };
  const chosen = requested ?? (envExists ? existing : detected === "fleet-8" ? "fleet" : detected);
  const tier = manifest.sizing.tiers.find((t) => t.id === chosen);
  if (!tier) return { error: `Unknown Arctic tier: choose ${manifest.sizing.tiers.map((t) => t.id).join(", ")}` };
  if (requested && (box.vcpu === null || box.ramGb === null || box.freeDiskGb === null || box.vcpu < tier.vcpu || nominalRamGb(box.ramGb) < tier.ramGb || box.freeDiskGb < tier.diskGb)) {
    return { error: `This server has not passed the ${chosen} resource requirements. Run foxden status --full before installing this capacity.` };
  }
  return { tier: chosen };
}

/** Reserve the box's shared part and what every sibling adds before choosing Arctic's bot tier. Arctic is judged last
 * and reserves one meeting's worth beside them (`claimFor`); its other bots are a ceiling, the largest tier whose floor
 * the box meets, and each starts a meeting only when the box has room at that moment. Existing Arctic keeps its
 * recorded capacity, and a new box never opts into eight bots merely because extra hardware is available. */
export function combinedCapacity(
  manifests: readonly Manifest[], box: BoxResources, installedArctic?: Record<string, string>, installedIds: readonly string[] = [],
): SelectionAssessment {
  const arctic = manifests.find((m) => m.id === "recall");
  // `freeDiskGb` is space still available, not the volume's total capacity.
  // Existing data already occupies disk; reserve its manifest headroom only,
  // and nothing for the box's shared part, which is on the disk already.
  const diskClaims = (m: Manifest): Manifest => installedIds.includes(m.id)
    ? { ...m, sizing: { ...m.sizing, headroomGb: 0, tiers: m.sizing.tiers.map((t) => ({ ...t, diskGb: m.sizing.headroomGb, adds: { ...t.adds, diskGb: m.sizing.headroomGb } })) } } : m;
  const shared = installedIds.length > 0 ? { ...BOX_SHARED, diskGb: 0 } : BOX_SHARED;
  if (!arctic) return assessSelection(manifests.map(diskClaims), box, shared);
  if (box.vcpu === null || box.ramGb === null || box.freeDiskGb === null) {
    throw new Error("Combined Arctic installation requires measured CPU, RAM and free disk before planning.");
  }
  const siblings = manifests.filter((m) => m.id !== "recall").map(diskClaims);
  const fits = assessSelection([...siblings, diskClaims(arctic)], box, shared).products.at(-1)!.tier.id;
  if (installedArctic) {
    const recorded = effectiveValue(installedArctic.COMPOSE_FILE ?? "").split(":").map((f) => f.trim()).filter(Boolean);
    const names = [...arctic.stack.composeFiles, ...arctic.stack.overlays.map((o) => o.file), ...(arctic.stack.boxPostgres ? [arctic.stack.boxPostgres.overlay] : [])];
    const matches = (file: string, name: string) => file === name || file.endsWith(`/${name}`);
    const overlays = arctic.stack.overlays.filter((o) => recorded.some((f) => matches(f, o.file)));
    if (!arctic.stack.composeFiles.every((name) => recorded.some((f) => matches(f, name))) ||
        recorded.some((f) => !names.some((name) => matches(f, name))) || overlays.length > 1) {
      throw new Error("Arctic's recorded Compose files do not identify one supported capacity. Reconcile COMPOSE_FILE before changing this installation.");
    }
  }
  const capacity = installCapacity(arctic, box, installedArctic ?? {}, installedArctic !== undefined, undefined, fits);
  if ("error" in capacity) throw new Error(capacity.error);
  // Its claim, not the bare tier: alone in the list, the tier would be its own smallest and borrow nothing.
  const tier = claimFor(arctic, arctic.sizing.tiers.find((t) => t.id === capacity.tier)!);
  return assessSelection(manifests.map((m) => diskClaims(m.id === "recall"
    ? { ...m, sizing: { ...m.sizing, tiers: [tier] } } : m)), box, shared);
}

/** What a server already runs, as init's product step and its sizing check both need it. */
export interface InstalledOnBox {
  /** Manifest ids with an install on the box (`installedProducts`, the one definition of installed). */
  ids: readonly string[];
  /** Arctic's recorded `.env`, when Arctic is installed: its capacity is kept, never re-chosen. */
  arcticEnv?: Record<string, string>;
}

export const NOTHING_INSTALLED: InstalledOnBox = { ids: [] };

export async function readInstalled(fs: FsPort): Promise<InstalledOnBox> {
  const ids = await installedProducts(fs);
  const dir = ids.includes("recall") ? await locateInstall("recall", fs) : null;
  return dir === null ? { ids } : { ids, arcticEnv: Object.fromEntries(readEnvValues(await fs.readFile(`${dir}/.env`))) };
}

/** The installed products a selection does not itself name: those sharing the box's ingress, and Arctic with its
 * recorded capacity (kept, never re-chosen). Both sizing and the plan account for them. */
export function installedSiblings(selectedIds: readonly string[], installed: InstalledOnBox): {
  installedShared: Manifest[];
  installedArctic?: { manifest: Manifest; envValues: Record<string, string> };
} {
  const siblings = installed.ids.filter((id) => !selectedIds.includes(id)).map((id) => loadManifest(id));
  const installedShared = siblings.filter((m) => m.id !== "recall" && m.ingress.mode === "shared");
  const arctic = siblings.find((m) => m.id === "recall");
  return { installedShared, ...(arctic ? { installedArctic: { manifest: arctic, envValues: installed.arcticEnv ?? {} } } : {}) };
}

/** One sizing for a selection: the picked products plus every installed sibling (`installedSiblings`), judged by
 * `combinedCapacity`. The product step's meters and fit hints and init's own check call this, so what the picker shows
 * is what the check decides. Selected products come first in `products`. */
export function capacityWithInstalled(selected: readonly Manifest[], box: BoxResources, installed: InstalledOnBox): SelectionAssessment {
  const { installedShared, installedArctic } = installedSiblings(selected.map((m) => m.id), installed);
  return combinedCapacity([...selected, ...installedShared, ...(installedArctic ? [installedArctic.manifest] : [])], box, installed.arcticEnv, installed.ids);
}
