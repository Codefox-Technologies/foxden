import { productObjectStore } from "@codefox/shared/storage/product.ts";
import { env } from "@/lib/config/env";

export { ObjectExistsError } from "@codefox/shared/storage/index.ts";

/** Files written before the switch to Library are still read from `STORAGE_DIR`. */
export const {
  putObject,
  getObject,
  deleteObject,
  objectExists,
  getObjectStream,
  objectSize,
  readObjectHead,
  assembleObject,
} = productObjectStore("pampas", { dir: () => env().STORAGE_DIR, env: () => process.env });
