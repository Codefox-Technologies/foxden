import postgres from "postgres";
import { logError } from "@/lib/ops/log";
import { env } from "@/lib/config/env";
import { pgClient } from "@/lib/db/client";
import {
  ACCESS_CHANNEL, DELIVERED_CHANNEL, DISPATCHER_ELECTION_KEY, NOTICE_CHANNEL, WAKE_CHANNEL, describeHolder, dispatchPass, pruneDeliveries,
  type PassResult,
} from "./dispatcher";
import { processGate } from "@/lib/ops/fence";
import { LiveHub } from "./hub";

/**
 * The hub runs in every process; the dispatcher in exactly one, holding a session advisory lock on a
 * dedicated connection (if it drops, the lock goes and another process takes over; passes are also
 * serialised, so an overlap is harmless). NOTIFY only ever wakes: correctness never depends on it. Under
 * the maintenance fence the dispatcher idles.
 */
const PASS_MS = 1_000;
const POLL_MS = 2_000;
const RECHECK_MS = 15_000;
const ELECT_MS = 5_000;
const PRUNE_MS = 10 * 60_000;
const PRESENCE_SWEEP_MS = 5_000;
export const LAG_WARN_MS = 30_000;

/** Null, assigning nothing, while the maintenance fence is up. */
export async function fencedPass(sql: postgres.Sql = pgClient()): Promise<PassResult | null> {
  const r = await processGate.admit(() => dispatchPass(sql));
  return r.admitted ? r.value : null;
}

interface Runtime { hub: LiveHub; stop: () => Promise<void> }
const g = globalThis as unknown as { __sechuraLive?: Runtime; __sechuraLiveStopping?: boolean; __sechuraLiveSignals?: true };

export function liveRuntime(): Runtime {
  return (g.__sechuraLive ??= startRuntime());
}

/** At once, rather than at their next heartbeat. This never starts a runtime. */
export async function presenceChoiceChanged(principalId: string): Promise<void> {
  if (g.__sechuraLiveStopping || !g.__sechuraLive) return;
  await g.__sechuraLive.hub.refreshPresence(principalId).catch((e) => logError("[presence] refresh failed", e));
}

/** The stream routes then open and remember nothing more. */
export function liveStopping(): boolean {
  return g.__sechuraLiveStopping === true;
}

/**
 * `next start` answers SIGTERM with `server.close()` and exits only once every open connection has ended,
 * and a live stream never ends by itself. So at the signal this ends every stream and lets the
 * dispatcher's lock go; Next still does the exiting.
 */
export function stopLiveOnSignal(): void {
  if (g.__sechuraLiveSignals) return;
  g.__sechuraLiveSignals = true;
  const stop = () => {
    if (g.__sechuraLiveStopping) return;
    g.__sechuraLiveStopping = true;
    void g.__sechuraLive?.stop().catch((e) => logError("[live] stop failed", e));
  };
  process.once("SIGTERM", stop);
  process.once("SIGINT", stop);
}

function startRuntime(): Runtime {
  const sql = pgClient();
  const hub = new LiveHub({ appSecret: env().APP_SECRET, sql });
  const timers: Array<ReturnType<typeof setInterval>> = [];
  const listeners: Array<{ unlisten: () => Promise<void> }> = [];
  let stopped = false;

  const poll = () => void hub.poll().catch((e) => logError("[live] poll failed", e));
  const recheck = () => void hub.recheckAccess().catch((e) => logError("[live] access re-check failed", e));
  void sql.listen(DELIVERED_CHANNEL, poll).then((l) => listeners.push(l)).catch((e) => logError("[live] listen failed", e));
  void sql.listen(ACCESS_CHANNEL, recheck).then((l) => listeners.push(l)).catch((e) => logError("[live] listen failed", e));
  void sql.listen(NOTICE_CHANNEL, (raw) => {
    const n = JSON.parse(raw) as { to: string; about: string | { boardId: string } };
    void hub.notice(n.to, n.about).catch((e) => logError("[live] notice failed", e));
  }).then((l) => listeners.push(l)).catch((e) => logError("[live] listen failed", e));
  timers.push(setInterval(() => { if (hub.size) poll(); }, POLL_MS));
  timers.push(setInterval(() => { if (hub.size) recheck(); }, RECHECK_MS));
  timers.push(setInterval(() => hub.sweepPresence(), PRESENCE_SWEEP_MS));

  let holder: postgres.Sql | null = null;
  let passing = false;
  let again = false;
  let warnedAt = 0;
  const pass = async () => {
    if (!holder || stopped) return;
    if (passing) { again = true; return; }
    passing = true;
    try {
      do {
        again = false;
        const r = await fencedPass(sql);
        if (!r) break; // Fenced: the first tick after it lowers catches up
        if (r.heldForMs > LAG_WARN_MS && r.holderXid && Date.now() - warnedAt > 60_000) {
          warnedAt = Date.now();
          const who = await describeHolder(sql, r.holderXid).catch(() => `xid ${r.holderXid}`);
          console.warn(`[live] delivery held ${Math.round(r.heldForMs / 1000)} s by an open transaction in this database: ${who}`);
        }
      } while (again);
    } catch (e) {
      logError("[live] dispatcher pass failed", e);
    } finally {
      passing = false;
    }
  };
  const elect = async () => {
    if (holder || stopped) return;
    // A single-connection client of its own: the session lock lives and dies with it.
    const conn = postgres(env().DATABASE_URL, { max: 1, idle_timeout: 0, onnotice: () => {} });
    try {
      const [{ ok }] = await conn<[{ ok: boolean }]>`SELECT pg_try_advisory_lock(${DISPATCHER_ELECTION_KEY}) AS ok`;
      if (!ok) return void (await conn.end());
      holder = conn;
      await conn.listen(WAKE_CHANNEL, () => void pass());
      void pass();
    } catch (e) {
      holder = null;
      await conn.end({ timeout: 1 }).catch(() => {});
      logError("[live] dispatcher election failed", e);
    }
  };
  timers.push(setInterval(() => void pass(), PASS_MS));
  timers.push(setInterval(() => {
    if (!holder) return void elect();
    // Still ours? A dropped connection released the lock.
    holder`SELECT 1`.catch(() => {
      const h = holder;
      holder = null;
      void h?.end({ timeout: 1 }).catch(() => {});
    });
  }, ELECT_MS));
  timers.push(setInterval(() => {
    if (holder) void processGate.admit(() => pruneDeliveries(sql)).catch((e) => logError("[live] prune failed", e));
  }, PRUNE_MS));
  for (const t of timers) t.unref?.();
  void elect();

  return {
    hub,
    stop: async () => {
      stopped = true;
      for (const t of timers) clearInterval(t);
      hub.closeAll();
      for (const l of listeners) await l.unlisten().catch(() => {});
      await holder?.end({ timeout: 1 }).catch(() => {});
      holder = null;
      g.__sechuraLive = undefined;
    },
  };
}
