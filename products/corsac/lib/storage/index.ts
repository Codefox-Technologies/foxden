import { LibraryObjectError } from "@codefox/shared/storage/library.ts";
import { objectStoreTarget, productObjectStore } from "@codefox/shared/storage/product.ts";
import { env } from "@/lib/config/env";

export { ObjectExistsError } from "@codefox/shared/storage/index.ts";

/**
 * Every file Corsac keeps (originals, sealed artifacts, certificates, signature images, logos) lives in Library
 * whenever the box links the two (`LIBRARY_ORIGIN` + `LIBRARY_FILES_SECRET`), and on `STORAGE_DIR` only standalone.
 * Files written before the switch are still read from `STORAGE_DIR`.
 */
export const {
  putObject,
  getObject,
  deleteObject,
  objectExists,
} = productObjectStore("corsac", { dir: () => env().STORAGE_DIR, env: () => process.env });

/** How long one answer of {@link filesReachable} stands, so a health poll does not knock on Library every time. */
export const FILES_PROBE_MS = 60_000;
/** The longest one probe waits: a Library that does not answer is unreachable, and the health check never hangs on it. */
const FILES_PROBE_TIMEOUT_MS = 2_000;
let probed: { at: number; ok: boolean } | null = null;
let probing: Promise<boolean> | null = null;

/**
 * Can Corsac reach its file store now? Asked for a key that is never written: an answer either way is reachable; a
 * refusal or no answer is not. With the store in Library, Library down means uploads fail and signers cannot see
 * what they sign, which the health check reports without counting it against Corsac's own readiness.
 *
 * Answers from memory and asks again behind the caller once the minute is up, one probe at a time, so a health poll
 * or Admin's mirror read never waits on Library; only the very first ask waits, and never past the probe's timeout.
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

/**
 * Library, by name, for the health check and Admin's Products page: `reachable` or `unreachable` while Corsac keeps
 * its files there, null while they are on its own disk (running alone). The same cached answer as {@link filesReachable}.
 */
export async function libraryState(now = Date.now()): Promise<"reachable" | "unreachable" | null> {
  if (objectStoreTarget("corsac", process.env).kind !== "library") return null;
  return (await filesReachable(now)) ? "reachable" : "unreachable";
}

/** What a person reads when their action needed the file store and Library did not answer. */
export const FILE_STORE_DOWN = "Corsac's file store, Vulpes Library, cannot be reached right now. Try again once it is back.";

/**
 * True when `e` is the file store not answering: no connection, no answer in time, or a 5xx in Library's place (a
 * proxy answering for it). False while Corsac keeps its files on its own disk, where no such failure exists.
 */
export function fileStoreDown(e: unknown, env: Record<string, string | undefined> = process.env): boolean {
  if (objectStoreTarget("corsac", env).kind !== "library") return false;
  if (e instanceof LibraryObjectError) return e.status >= 500;
  if (!(e instanceof Error)) return false;
  return e.name === "TimeoutError" || e.name === "AbortError" || (e instanceof TypeError && /fetch failed/i.test(e.message));
}
