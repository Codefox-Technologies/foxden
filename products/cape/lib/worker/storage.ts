import { access, constants } from "node:fs/promises";
import { join } from "node:path";

/** Review F2 I6: written once on the recordings volume at provisioning (and present in the image's /data, so a named
 * volume starts with it). Its absence means STORAGE_DIR is not the volume — most likely an unmounted mountpoint. */
export const VOLUME_SENTINEL = ".cape-volume";

export async function storageVolumeProblem(dir: string): Promise<"storage_volume_not_mounted" | "storage_volume_not_writable" | null> {
  try { await access(join(dir, VOLUME_SENTINEL), constants.F_OK); } catch { return "storage_volume_not_mounted"; }
  try { await access(dir, constants.W_OK); } catch { return "storage_volume_not_writable"; }
  return null;
}
