import { productObjectStore } from "@codefox/shared/storage/product.ts";
import { config } from "@/lib/config";

/** Files written before the switch to Library are still read from `STORAGE_DIR`. */
export const {
  putObject,
  getObject,
  deleteObject,
  getObjectStream,
} = productObjectStore("communications", { dir: () => config().STORAGE_DIR, env: () => process.env });
