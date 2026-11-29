/**
 * Which copy of a staged stack file a box holds: doctor's `stack-files` row.
 * Three answers, and none of them guesses a direction:
 *   current: byte-identical to the copy this binary embeds;
 *   older  : a copy an earlier foxden release carried (shipped.data.ts), so
 *             the box missed whatever changed since that release;
 *   unknown: no release carried it: edited on the box, shipped by a deploy
 *             workflow from some commit, or newer than this binary. Doctor
 *             leaves those alone: re-staging would overwrite the edit, or roll
 *             the file back.
 */
import { createHash } from "node:crypto";
import { hasStackFile, stackFile } from "./files.ts";
import { SHIPPED, type ShippedCopy } from "./shipped.data.ts";

export type CopyState = { state: "current" } | { state: "older"; release: string } | { state: "unknown" };

type ShippedTable = Readonly<Record<string, Readonly<Record<string, readonly ShippedCopy[]>>>>;

export function sha256Hex(content: string): string {
  return createHash("sha256").update(content).digest("hex");
}

export function classifyCopy(productId: string, relPath: string, boxSha256: string, shipped: ShippedTable = SHIPPED): CopyState {
  if (hasStackFile(productId, relPath) && sha256Hex(stackFile(productId, relPath)) === boxSha256) return { state: "current" };
  const hit = shipped[productId]?.[relPath]?.find((copy) => copy.sha256 === boxSha256);
  return hit ? { state: "older", release: hit.release } : { state: "unknown" };
}
