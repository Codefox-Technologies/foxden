import "server-only";
import { sealTranscriptBatch } from "./db";

/**
 * Bring every stored transcript line onto the current key (lib/db.ts
 * `sealTranscriptBatch`): at boot, that is the one-time encryption of an
 * existing install's plaintext rows; after a key rotation, the re-seal under
 * the new key. Batches yield to the event loop between them, so a large
 * database is sealed in the background while the app serves.
 *
 * Also periodic, for rows written by anything other than this process (the
 * SQLite import in scripts/migrate.mjs, a test seed) — they read fine
 * meanwhile, but are not in the search index until swept.
 */

const EVERY_MS = 15 * 60 * 1000;
// Not at the instant of boot: the E2E harness seeds the database just after
// the server answers /api/health. A minute is also well clear of the
// entrypoint's migrate.mjs, which has finished before the server starts.
const FIRST_RUN_MS = 60 * 1000;

export async function sealAllTranscripts(): Promise<{ sealed: number; unreadable: number }> {
  let sealed = 0;
  let unreadable = 0;
  for (;;) {
    const batch = await sealTranscriptBatch();
    sealed += batch.sealed;
    unreadable += batch.unreadable;
    if (!batch.more) break;
    await new Promise((resolve) => setImmediate(resolve));
  }
  if (sealed) console.log(`[transcript-crypto] sealed ${sealed} transcript line(s) under the current key`);
  if (unreadable) {
    console.error(
      `[transcript-crypto] ${unreadable} transcript line(s) are sealed with a key that is not configured. ` +
        `CALENDAR_TOKEN_KEY/AUTH_SECRET changed without CALENDAR_TOKEN_KEY_PREVIOUS set to the old value; ` +
        `those meetings will not open until it is. Nothing was changed.`,
    );
  }
  return { sealed, unreadable };
}

let started = false;

/** Started once from instrumentation.ts; a no-op on every later call. */
export function startTranscriptSealLoop(): void {
  if (started) return;
  started = true;
  const tick = () =>
    void sealAllTranscripts().catch((err) =>
      console.error(`[transcript-crypto] sweep failed: ${err instanceof Error ? err.message : err}`),
    );
  setTimeout(tick, FIRST_RUN_MS).unref();
  setInterval(tick, EVERY_MS).unref();
}
