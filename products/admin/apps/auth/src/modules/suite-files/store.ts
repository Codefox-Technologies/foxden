import { productObjectStore } from "@codefox/shared/storage/product.ts";
import { env } from "@/config/env";

/**
 * In Library whenever the box links Admin to it (`LIBRARY_ORIGIN` and `LIBRARY_FILES_SECRET`), on
 * `STORAGE_DIR` only standalone. Resolved on every call, so linking a box needs no restart logic here.
 */
export const suiteFileObjects = productObjectStore("management", { dir: () => env().STORAGE_DIR, env: () => process.env });

/** `suite_files_object_key_ck` holds the row to it. */
export const objectKeyFor = (id: string): string => `suite-files/${id}`;
