import { LibraryObjectError } from "@codefox/shared/storage/library.ts";
import { objectStoreTarget, productObjectStore } from "@codefox/shared/storage/product.ts";
import { env } from "@/lib/config/env";

export { ObjectExistsError } from "@codefox/shared/storage/index.ts";

/**
 * In Library whenever the box links the two (`LIBRARY_ORIGIN` and `LIBRARY_FILES_SECRET`), else on
 * `STORAGE_DIR`. Older files are still read from `STORAGE_DIR`.
 */
export const {
  putObject,
  getObject,
  deleteObject,
  objectExists,
} = productObjectStore("corsac", { dir: () => env().STORAGE_DIR, env: () => process.env });

/** So a health poll does not ask Library every time. */
export const FILES_PROBE_MS = 60_000;
/** The health check must never hang on Library. */
const FILES_PROBE_TIMEOUT_MS = 2_000;
let probed: { at: number; ok: boolean } | null = null;
let probing: Promise<boolean> | null = null;

/**
 * Asks for a key that is never written: any answer is reachable. Answers from memory and asks again behind the
 * caller, one probe at a time; only the very first ask waits, never past the probe's timeout.
 */
export async function filesReachable(now = Date.now()): Promise<boolean> {
  if (probed && now - probed.at < FILES_PROBE_MS) return probed.ok;
  probing ??= probe(now).finally(() => {
    probing = null;
  });
  return probed ? probed.ok : probing;
}

async function probe(now: number): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let ok = true;
  try {
    await Promise.race([
      objectExists("health/probe"),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error("no answer")), FILES_PROBE_TIMEOUT_MS);
      }),
    ]);
  } catch {
    ok = false;
  } finally {
    clearTimeout(timer);
  }
  probed = { at: now, ok };
  return ok;
}

/** Null while the files are on Corsac's own disk. The same cached answer as {@link filesReachable}. */
export async function libraryState(now = Date.now()): Promise<"reachable" | "unreachable" | null> {
  if (objectStoreTarget("corsac", process.env).kind !== "library") return null;
  return (await filesReachable(now)) ? "reachable" : "unreachable";
}

export const FILE_STORE_DOWN = "Corsac's file store, Vulpes Library, cannot be reached right now. Try again once it is back.";

/**
 * No connection, no answer in time, or a 5xx in Library's place. False while the files are on Corsac's own
 * disk.
 */
export function fileStoreDown(e: unknown, env: Record<string, string | undefined> = process.env): boolean {
  if (objectStoreTarget("corsac", env).kind !== "library") return false;
  if (e instanceof LibraryObjectError) return e.status >= 500;
  if (!(e instanceof Error)) return false;
  return e.name === "TimeoutError" || e.name === "AbortError" || (e instanceof TypeError && /fetch failed/i.test(e.message));
}
