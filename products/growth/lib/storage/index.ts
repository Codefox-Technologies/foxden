import { productObjectStore } from "@codefox/shared/storage/product.ts";
import { env } from "@/lib/config/env";

/**
 * Files live in Library whenever the box links the two (`LIBRARY_ORIGIN` + `LIBRARY_FILES_SECRET`), and on
 * `STORAGE_DIR` only while Growth runs alone.
 */
export const { putObject, getObject, deleteObject, getObjectStream } = productObjectStore("growth", { dir: () => env().STORAGE_DIR, env: () => process.env });
