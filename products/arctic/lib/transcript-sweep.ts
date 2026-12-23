import "server-only";
import { getDb, purgePrivateGlossary, sealChatBatch, sealMeetingBatch, sealTranscriptBatch } from "./db";

/**
 * Puts every transcript line, chat message and private meeting on the current key: on the first boot after an
 * upgrade, after a rotation, and every so often for rows written outside this process. Such rows read fine
 * meanwhile, but search cannot find them until then.
 */

const EVERY_MS = 15 * 60 * 1000;
// A minute, well clear of the entrypoint's migrate.mjs.
const FIRST_RUN_MS = 60 * 1000;

type Batch = { sealed: number; unreadable: number; more: boolean };

async function drain(next: () => Promise<Batch>): Promise<{ sealed: number; unreadable: number }> {
  let sealed = 0;
  let unreadable = 0;
  for (;;) {
    const batch = await next();
    sealed += batch.sealed;
    unreadable += batch.unreadable;
    if (!batch.more) break;
    await new Promise((resolve) => setImmediate(resolve));
  }
  return { sealed, unreadable };
}

function report(what: string, r: { sealed: number; unreadable: number }): void {
  if (r.sealed) console.log(`[transcript-crypto] sealed ${r.sealed} ${what} under the current key`);
  if (r.unreadable) {
    console.error(
      `[transcript-crypto] ${r.unreadable} ${what} are sealed with a key that is not configured. ` +
        `CALENDAR_TOKEN_KEY/AUTH_SECRET changed without CALENDAR_TOKEN_KEY_PREVIOUS set to the old value; ` +
        `those meetings will not open until it is. Nothing was changed.`,
    );
  }
}

export async function sealAllTranscripts(): Promise<{ sealed: number; unreadable: number }> {
  const r = await drain(() => sealTranscriptBatch());
  report("transcript line(s)", r);
  return r;
}

export async function sealAllWritten(): Promise<{ sealed: number; unreadable: number }> {
  const chat = await drain(() => sealChatBatch());
  report("chat message(s)", chat);
  const meetings = await drain(() => sealMeetingBatch());
  report("private meeting(s)", meetings);
  // For meetings that were private before the glossary stopped reading them.
  const db = getDb();
  if (db) await db.begin((tx) => purgePrivateGlossary(tx));
  return { sealed: chat.sealed + meetings.sealed, unreadable: chat.unreadable + meetings.unreadable };
}

export async function sealAllContent(): Promise<{ sealed: number; unreadable: number }> {
  const t = await sealAllTranscripts();
  const w = await sealAllWritten();
  return { sealed: t.sealed + w.sealed, unreadable: t.unreadable + w.unreadable };
}

let started = false;

/** Does nothing on a second call. */
export function startTranscriptSealLoop(): void {
  if (started) return;
  started = true;
  const tick = () =>
    void sealAllContent().catch((err) =>
      console.error(`[transcript-crypto] sweep failed: ${err instanceof Error ? err.message : err}`),
    );
  setTimeout(tick, FIRST_RUN_MS).unref();
  setInterval(tick, EVERY_MS).unref();
}
