import { sql } from "drizzle-orm";
import { errorText } from "@/lib/ops/log";
import { ImapFlow } from "imapflow";
import { env } from "@/lib/config/env";
import { getDb } from "@/lib/db/client";
import { one, rows, toDate, withCommandTx, type Tx } from "@/lib/db/tx";
import { admitOrThrow, fenceClosed, MaintenanceError } from "@/lib/ops/fence";
import { vetHost } from "../egress";
import { openSecret, type EndpointRow } from "../endpoints";
import { receiveInbound } from "../receive";
import { emailInput, parseEmail, RAW_CAP } from "./parse";

/**
 * One connection per enabled mailbox in the worker; the server's EXISTS push (or a 60 s backstop) wakes a
 * fetch of every UID past the cursor. IDLE is entered explicitly after each fetch: imapflow's auto-IDLE
 * did not start reliably.
 * The event, its dispatch AND the cursor advance commit together, and Message-ID dedup absorbs a re-fetch
 * or a renumbered mailbox.
 * Not a job, so it takes the maintenance fence itself: a fence stops the batch after the message in hand.
 * The host is vetted by the egress guard and dialled by address, so a mailbox can't be aimed inside.
 */

const BACKSTOP_MS = 60_000;
/** For the mail server's clock and INTERNALDATE's whole seconds. */
const ARRIVAL_SKEW_MS = 5 * 60_000;

/** Postgres class 22: this message's bytes, not the database, are the problem. */
function isDataException(e: unknown): boolean {
  for (let x = e as { code?: unknown; cause?: unknown } | undefined, i = 0; x && i < 3; x = x.cause as typeof x, i++) {
    if (typeof x.code === "string" && x.code.startsWith("22")) return true;
  }
  return false;
}
const RELOAD_MS = 60_000;

interface ImapSettings { host: string; port: number; secure: boolean; user: string }

export function imapSettingsOf(ep: EndpointRow): ImapSettings | null {
  const c = (ep.config as { imap?: ImapSettings }).imap;
  return c && ep.secret_box ? c : null;
}

export async function connectMailbox(ep: EndpointRow): Promise<ImapFlow> {
  const s = imapSettingsOf(ep);
  if (!s) throw new Error(`mailbox ${ep.key} has no IMAP settings`);
  const { address, servername } = await vetHost(s.host, s.port);
  const client = new ImapFlow({
    host: address, port: s.port, secure: s.secure, ...(servername ? { servername } : {}),
    auth: { user: s.user, pass: openSecret(ep.secret_box!) },
    logger: false, emitLogs: false,
  });
  client.on("error", () => { /* Surfaced by the next command; the runner reconnects */ });
  await client.connect();
  return client;
}

async function saveCursor(tx: Tx, endpointId: string, uidValidity: string, uid: number): Promise<void> {
  // GREATEST: two workers on one mailbox never move it backwards.
  await tx.execute(sql`
    INSERT INTO mailbox_cursor (endpoint_id, uid_validity, last_uid) VALUES (${endpointId}, ${uidValidity}, ${uid})
    ON CONFLICT (endpoint_id) DO UPDATE SET
      last_uid = CASE WHEN mailbox_cursor.uid_validity = EXCLUDED.uid_validity THEN GREATEST(mailbox_cursor.last_uid, EXCLUDED.last_uid) ELSE EXCLUDED.last_uid END,
      uid_validity = EXCLUDED.uid_validity, updated_at = now()`);
}

/** Returns how many were committed (new or duplicate). Stops at a fence. */
export async function intakeOnce(ep: EndpointRow, client: ImapFlow): Promise<number> {
  const lock = await client.getMailboxLock("INBOX");
  let n = 0;
  try {
    const box = client.mailbox;
    if (!box) throw new Error("INBOX not open");
    const uidValidity = String(box.uidValidity);
    const cur = await one<{ uid_validity: string; last_uid: string; updated_at: unknown }>(getDb() as never, sql`
      SELECT uid_validity, last_uid::text, updated_at FROM mailbox_cursor WHERE endpoint_id = ${ep.id}`);
    const continuing = cur?.uid_validity === uidValidity;
    const lastUid = continuing ? Number(cur.last_uid) : 0;
    if (!box.exists) return 0;
    // Without a cursor for this numbering, take only mail that arrived since the endpoint was created (a new
    // mailbox's history starts nothing) or since the cursor last moved (a renumbered mailbox doesn't replay
    // old mail): dedup only reaches back 30 days.
    const since = continuing ? null : new Date(toDate(cur ? cur.updated_at : ep.created_at)!.getTime() - ARRIVAL_SKEW_MS);
    const uids: number[] = [];
    let skippedTo = 0;
    // `n:*` answers the newest message even when n is past it: filter.
    for await (const m of client.fetch(`${lastUid + 1}:*`, { uid: true, internalDate: true }, { uid: true })) {
      if (m.uid <= lastUid) continue;
      if (since && !(m.internalDate && new Date(m.internalDate) >= since)) skippedTo = Math.max(skippedTo, m.uid);
      else uids.push(m.uid);
    }
    uids.sort((a, b) => a - b);
    let stopped = false;
    for (const uid of uids) {
      if (fenceClosed()) { stopped = true; break; }
      const m = await client.fetchOne(String(uid), { uid: true, source: { maxLength: RAW_CAP } }, { uid: true });
      const alsoInTx = (tx: Tx) => saveCursor(tx, ep.id, uidValidity, uid);
      let parsed;
      try {
        if (!m || !m.source) throw new Error("no source");
        parsed = await parseEmail(m.source, ep.key, "imap", `imap.${uidValidity}.${uid}@${ep.id}`);
      } catch (e) {
        // A message that can't be parsed must not block the mailbox.
        console.warn(`[intake] ${ep.key}: skipped UID ${uid}: ${errorText(e)}`);
        await admitOrThrow(() => withCommandTx(alsoInTx));
        n++;
        continue;
      }
      try {
        await receiveInbound({ ...emailInput(ep.workspace_id, ep.id, ep.key, parsed), alsoInTx });
      } catch (e) {
        // One the database refuses as data would fail the same way forever: skip it too.
        if (!isDataException(e)) throw e;
        console.warn(`[intake] ${ep.key}: skipped UID ${uid}: ${errorText(e)}`);
        await admitOrThrow(() => withCommandTx(alsoInTx));
      }
      n++;
    }
    // So what was passed over is never looked at again.
    if (skippedTo && !stopped) await admitOrThrow(() => withCommandTx((tx) => saveCursor(tx, ep.id, uidValidity, skippedTo)));
  } catch (e) {
    if (!(e instanceof MaintenanceError)) throw e; // The fence went up mid-batch: resume after it
  } finally {
    lock.release();
  }
  return n;
}

const sleep = (ms: number, signal: AbortSignal) => new Promise<void>((r) => {
  const t = setTimeout(r, ms);
  signal.addEventListener("abort", () => { clearTimeout(t); r(); }, { once: true });
});

async function runMailbox(ep: EndpointRow, signal: AbortSignal): Promise<void> {
  let backoff = 1_000;
  while (!signal.aborted) {
    let client: ImapFlow | null = null;
    try {
      client = await connectMailbox(ep);
      backoff = 1_000;
      let wake: (() => void) | null = null;
      client.on("exists", () => wake?.());
      signal.addEventListener("abort", () => wake?.(), { once: true });
      while (!signal.aborted && client.usable) {
        if (fenceClosed()) await client.noop(); // Ends the previous IDLE (intakeOnce's first command does otherwise)
        else await intakeOnce(ep, client);
        // imapflow's IDLE runs until the next command, so it is not awaited: the next turn's command ends it.
        void client.idle().catch(() => undefined);
        await new Promise<void>((r) => {
          const t = setTimeout(r, fenceClosed() ? 1_000 : BACKSTOP_MS);
          wake = () => { clearTimeout(t); r(); };
        });
        wake = null;
      }
    } catch (e) {
      console.warn(`[intake] ${ep.key}: ${errorText(e)}; reconnecting in ${backoff / 1000}s`);
      await sleep(backoff, signal);
      backoff = Math.min(backoff * 2, 5 * 60_000);
    } finally {
      await client?.logout().catch(() => client?.close());
    }
  }
}

/** Only when EMAIL_INTAKE=imap. Returns its stop. The mailbox list is re-read every minute. */
export function startMailIntake(): { stop: () => Promise<void> } {
  if (env().EMAIL_INTAKE !== "imap") return { stop: async () => {} };
  const stopAll = new AbortController();
  const running = new Map<string, { ac: AbortController; done: Promise<void>; sig: string }>();
  const reload = async () => {
    const eps = await rows<EndpointRow>(getDb() as never, sql`
      SELECT * FROM inbound_endpoint WHERE kind = 'mailbox' AND disabled_at IS NULL AND secret_box IS NOT NULL AND config ? 'imap'`);
    const want = new Map(eps.map((e) => [e.id, { ep: e, sig: JSON.stringify([e.config, e.secret_box, e.key]) }]));
    for (const [id, r] of running) {
      if (want.get(id)?.sig !== r.sig) { r.ac.abort(); await r.done; running.delete(id); }
    }
    for (const [id, { ep, sig }] of want) {
      if (running.has(id)) continue;
      const ac = new AbortController();
      stopAll.signal.addEventListener("abort", () => ac.abort(), { once: true });
      running.set(id, { ac, sig, done: runMailbox(ep, ac.signal) });
    }
  };
  const loop = (async () => {
    while (!stopAll.signal.aborted) {
      await reload().catch((e) => console.warn(`[intake] reload failed: ${errorText(e)}`));
      await sleep(RELOAD_MS, stopAll.signal);
    }
  })();
  return {
    stop: async () => {
      stopAll.abort();
      await loop;
      await Promise.all([...running.values()].map((r) => r.done));
    },
  };
}
