/**
 * Which copy of a staged stack file a box holds: doctor's `stack-files` row.
 * Three answers, and none of them guesses a direction:
 *   current: byte-identical to the copy this binary embeds;
 *   older  : a copy an earlier foxden release carried (shipped.data.ts, and
 *             shipped.public.data.ts for the public releases), so the box
 *             missed whatever changed since that release;
 *   unknown: no release carried it: edited on the box, shipped by a deploy
 *             workflow from some commit, or newer than this binary. Doctor
 *             leaves those alone: re-staging would overwrite the edit, or roll
 *             the file back.
 */
import { createHash } from "node:crypto";
import { hasStackFile, stackFile } from "./files.ts";
import { SHIPPED, type ShippedCopy } from "./shipped.data.ts";
import { PUBLIC_RELEASES, type PublicRelease } from "./shipped.public.data.ts";

export type CopyState = { state: "current" } | { state: "older"; release: string } | { state: "unknown" };

type ShippedTable = Readonly<Record<string, Readonly<Record<string, readonly ShippedCopy[]>>>>;

export function sha256Hex(content: string): string {
  return createHash("sha256").update(content).digest("hex");
}

/**
 * The tagged releases' copies, then each public release's. A public binary is built from the public copy, which names
 * the public image registry and invented people where the source names Codefox's (tools/public-repo/export.py), so the
 * files it stages match no tagged release: without these, `foxden update` keeps every compose file such a box holds.
 * A copy carried again is named by the later release, as the tagged table names the newest release still carrying one.
 */
export function withPublicReleases(shipped: ShippedTable, releases: readonly PublicRelease[]): ShippedTable {
  const table: Record<string, Record<string, Array<{ sha256: string; release: string }>>> = {};
  for (const [id, files] of Object.entries(shipped)) {
    table[id] = Object.fromEntries(Object.entries(files).map(([rel, copies]) => [rel, copies.map((copy) => ({ ...copy }))]));
  }
  for (const release of releases) {
    for (const [id, files] of Object.entries(release.files)) {
      for (const [rel, sha256] of Object.entries(files)) {
        const copies = ((table[id] ??= {})[rel] ??= []);
        const known = copies.find((copy) => copy.sha256 === sha256);
        if (known) known.release = release.release;
        else copies.push({ sha256, release: release.release });
      }
    }
  }
  return table;
}

const EVERY_RELEASE = withPublicReleases(SHIPPED, PUBLIC_RELEASES);

export function classifyCopy(productId: string, relPath: string, boxSha256: string, shipped: ShippedTable = EVERY_RELEASE): CopyState {
  if (hasStackFile(productId, relPath) && sha256Hex(stackFile(productId, relPath)) === boxSha256) return { state: "current" };
  const hit = shipped[productId]?.[relPath]?.find((copy) => copy.sha256 === boxSha256);
  return hit ? { state: "older", release: hit.release } : { state: "unknown" };
}
