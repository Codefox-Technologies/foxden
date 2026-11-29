import { productObjectStore } from "@codefox/shared/storage/product.ts";
import { config } from "@/lib/config";

/**
 * Pasted-image attachments live in Library whenever the box links the two (`LIBRARY_ORIGIN` +
 * `LIBRARY_FILES_SECRET`), and on `STORAGE_DIR` only standalone. Files
 * written before the switch are still read from `STORAGE_DIR`.
 */
export const {
  putObject,
  deleteObject,
  getObjectStream,
} = productObjectStore("communications", { dir: () => config().STORAGE_DIR, env: () => process.env });
