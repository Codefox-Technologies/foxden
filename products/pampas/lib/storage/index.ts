import { productObjectStore } from "@codefox/shared/storage/product.ts";
import { env } from "@/lib/config/env";

export { ObjectExistsError } from "@codefox/shared/storage/index.ts";

/**
 * Every file Pampas keeps (respondents' uploads, exports, share images, fonts) lives in Library whenever the box
 * links the two (`LIBRARY_ORIGIN` + `LIBRARY_FILES_SECRET`), and on `STORAGE_DIR` only standalone.
 * Files written before the switch are still read from `STORAGE_DIR`.
 */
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
