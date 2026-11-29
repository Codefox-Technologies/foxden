import { productObjectStore } from "@codefox/shared/storage/product.ts";
import { env } from "@/config/env";

/**
 * Where the gateway's file bytes live: in Vulpes Library
 * whenever the box links Admin to it (`LIBRARY_ORIGIN` + `LIBRARY_FILES_SECRET`, written by
 * `foxden link set`), on `STORAGE_DIR` only standalone. Resolved on every call, so linking a box
 * needs no restart logic here. `suite_files` keeps each file's row; this keeps its bytes.
 */
export const suiteFileObjects = productObjectStore("management", { dir: () => env().STORAGE_DIR, env: () => process.env });

/** The one key a file's bytes are kept under; `suite_files_object_key_ck` holds the row to it. */
export const objectKeyFor = (id: string): string => `suite-files/${id}`;
