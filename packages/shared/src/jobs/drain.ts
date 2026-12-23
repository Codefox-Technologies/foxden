/**
 * An opt-in barrier so an update never snapshots while admitted work is still running. Files on a volume shared
 * with the updater, since a fence in the database would be inside the snapshot:
 * <dir>/signal/fence: one line, its id (32 hex). Written only by the updater; mount it read-only in the product.
 * <dir>/acks/member.<role>.<16 hex>: this process is alive; its mtime is the heartbeat.
 * <dir>/acks/ack.<role>.<16 hex>: drained for the fence id it holds.
 * A fence closes ADMISSION, and the acknowledgement waits for everything admitted before it. Admission and the
 * in-flight count change synchronously, so nothing slips between.
 * Fail closed: the gate is closed until the first successful read, while the fence file is malformed, a directory
 * is missing, or this process cannot register or heartbeat.
 * Work inside admitted work still running is never refused, and is counted on its own, so it holds the
 * acknowledgement even if its parent ends first. A continuation that outlives its unit is admitted afresh, so a
 * fence refuses it.
 */

import { AsyncLocalStorage } from "node:async_hooks";
import { randomBytes } from "node:crypto";
import { rmSync } from "node:fs";
import { readFile, rename, rm, stat, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";

export const FENCE_ID_RE = /^[0-9a-f]{32}$/;
export const FENCE_ROLE_RE = /^[a-z][a-z0-9-]{0,31}$/;

export type Admission<T> = { admitted: true; value: T } | { admitted: false };

/** What a job worker (or any loop) needs from a drain gate. */
export interface AdmissionGate {
  /** Runs `fn` as admitted work, or does not run it while the gate is closed. */
  admit<T>(fn: () => Promise<T>): Promise<Admission<T>>;
  /** True while new work must not start (fenced, or fence state unknown). */
  closed(): boolean;
}

export type FencePhase = "starting" | "open" | "fenced" | "error";

export interface FenceState {
  phase: FencePhase;
  /** The raised fence's id; null when open (or unknown). */
  fenceId: string | null;
  inFlight: number;
  /** The fence id this process last acknowledged. */
  ackedId: string | null;
  /** Why the gate is closed in phase `error`. */
  error: string | null;
}

export interface FenceClientOptions {
  /** The fence root: holds `signal/` and `acks/`. */
  dir: string;
  /** This process's role (`app`, `worker` …): the updater may require one ack per role. */
  role: string;
  /** How often the fence file is read. Default 250 ms. */
  pollMs?: number;
  /** How often the member file's mtime is refreshed. Default 3 s. */
  heartbeatMs?: number;
  log?: (message: string) => void;
}

export interface FenceClient extends AdmissionGate {
  readonly memberId: string;
  /** Registers, reads the fence once, starts the poll and heartbeat timers. */
  start(): Promise<void>;
  /** Stops the timers and deregisters (removes the member and ack files). */
  stop(): Promise<void>;
  /** For `process.on("exit")`, so the updater need not wait out this process's heartbeat to know it is gone. */
  stopSync(): void;
  /** Reads the fence now (the timer calls this; tests call it directly). */
  check(): Promise<void>;
  /** True inside work this client admitted that has not finished. */
  inAdmitted(): boolean;
  state(): FenceState;
}

export function createFenceClient(options: FenceClientOptions): FenceClient {
  const { dir, role } = options;
  if (!FENCE_ROLE_RE.test(role)) throw new Error(`fence role must match ${FENCE_ROLE_RE}, got "${role}"`);
  const pollMs = options.pollMs ?? 250;
  const heartbeatMs = options.heartbeatMs ?? 3_000;
  const log = options.log ?? ((m: string) => console.warn(`[fence] ${m}`));

  const signalDir = join(dir, "signal");
  const ackDir = join(dir, "acks");
  const memberId = `${role}.${randomBytes(8).toString("hex")}`;
  const memberFile = join(ackDir, `member.${memberId}`);
  const ackFile = join(ackDir, `ack.${memberId}`);

  /** One admitted unit of work; `done` once it has finished (its continuations may live on). */
  interface Unit { readonly owner: symbol; done: boolean }
  const scope = new AsyncLocalStorage<Unit>();
  const token = Symbol(memberId);
  /** True inside a unit of this client that has not finished yet. */
  const insideLiveUnit = (): boolean => {
    const u = scope.getStore();
    return u !== undefined && u.owner === token && !u.done;
  };

  let phase: FencePhase = "starting";
  let fenceId: string | null = null;
  let ackedId: string | null = null;
  let error: string | null = null;
  let inFlight = 0;
  let registered = false;
  let acking: Promise<void> | null = null;
  let checking: Promise<void> | null = null;
  const timers: Array<ReturnType<typeof setInterval>> = [];
  let lastLogged = "";

  function fail(why: string): void {
    phase = "error";
    error = why;
    if (why !== lastLogged) {
      lastLogged = why;
      log(`admission closed: ${why}`);
    }
  }

  async function writeAtomic(path: string, content: string): Promise<void> {
    // `wx`: a name planted in a shared directory is never followed or reused.
    const tmp = `${path}.tmp.${randomBytes(6).toString("hex")}`;
    await writeFile(tmp, content, { flag: "wx", mode: 0o644 });
    try {
      await rename(tmp, path);
    } catch (e) {
      await rm(tmp, { force: true });
      throw e;
    }
  }

  /** Acknowledges the current fence once nothing admitted is still running. */
  function maybeAck(): Promise<void> {
    if (phase !== "fenced" || inFlight > 0 || fenceId === null || ackedId === fenceId) return Promise.resolve();
    if (acking) return acking;
    const id = fenceId;
    acking = writeAtomic(ackFile, `${id}\n`)
      .then(() => {
        // The fence may have moved on while the write was in flight.
        if (fenceId === id) {
          ackedId = id;
          log(`drained; acknowledged fence ${id}`);
        }
      })
      .catch((e: unknown) => {
        // Not acknowledged: the updater times out and aborts, which is safe.
        log(`could not write the acknowledgement for fence ${id}: ${(e as Error).message}`);
      })
      .finally(() => {
        acking = null;
      });
    return acking;
  }

  async function readFence(): Promise<string | null> {
    const st = await stat(signalDir);
    if (!st.isDirectory()) throw new Error(`${signalDir} is not a directory`);
    const ack = await stat(ackDir);
    if (!ack.isDirectory()) throw new Error(`${ackDir} is not a directory`);
    let raw: string;
    try {
      raw = await readFile(join(signalDir, "fence"), "utf8");
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw e;
    }
    const id = raw.split("\n", 1)[0]!.trim();
    if (!FENCE_ID_RE.test(id)) throw new Error("the fence file is malformed");
    return id;
  }

  async function checkOnce(): Promise<void> {
    let id: string | null;
    try {
      id = await readFence();
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      fail(code === "ENOENT" ? `the fence volume is not mounted at ${dir}` : (e as Error).message);
      return;
    }
    if (!registered) {
      fail("this process is not registered with the updater");
      return;
    }
    if (id === null) {
      if (phase !== "open") {
        if (phase === "fenced") log(`fence ${fenceId} lowered; admitting work`);
        phase = "open";
        fenceId = null;
        error = null;
        lastLogged = "";
        if (ackedId !== null) {
          ackedId = null;
          await rm(ackFile, { force: true }).catch(() => {});
        }
      }
      return;
    }
    if (phase !== "fenced" || fenceId !== id) {
      phase = "fenced";
      fenceId = id;
      error = null;
      lastLogged = "";
      log(`fence ${id} raised; admitting nothing, draining ${inFlight} in flight`);
    }
    await maybeAck();
  }

  function check(): Promise<void> {
    // One read at a time: overlapping reads could apply an old answer last.
    checking ??= checkOnce().finally(() => {
      checking = null;
    });
    return checking;
  }

  async function heartbeat(): Promise<void> {
    const now = new Date();
    try {
      await utimes(memberFile, now, now);
    } catch {
      try {
        await writeAtomic(memberFile, `${role}\n`);
      } catch (e) {
        registered = false;
        fail(`cannot heartbeat ${memberFile}: ${(e as Error).message}`);
        return;
      }
    }
    if (!registered) {
      registered = true;
      await check();
    }
  }

  async function start(): Promise<void> {
    try {
      await writeAtomic(memberFile, `${role}\n`);
      registered = true;
    } catch (e) {
      fail(`cannot register ${memberFile}: ${(e as Error).message}`);
    }
    await check();
    const poll = setInterval(() => void check(), pollMs);
    const beat = setInterval(() => void heartbeat(), heartbeatMs);
    poll.unref?.();
    beat.unref?.();
    timers.push(poll, beat);
  }

  async function stop(): Promise<void> {
    for (const t of timers.splice(0)) clearInterval(t);
    registered = false;
    phase = "error";
    error = "stopped";
    await rm(memberFile, { force: true }).catch(() => {});
    await rm(ackFile, { force: true }).catch(() => {});
  }

  function stopSync(): void {
    for (const t of timers.splice(0)) clearInterval(t);
    registered = false;
    phase = "error";
    error = "stopped";
    rmSync(memberFile, { force: true });
    rmSync(ackFile, { force: true });
  }

  async function admit<T>(fn: () => Promise<T>): Promise<Admission<T>> {
    // The check and the count change in the same synchronous step: no fence seen after this line can miss this unit.
    // Inside a running unit (already counted, so no ack was written) the fence is not asked.
    if (!insideLiveUnit() && phase !== "open") return { admitted: false };
    inFlight += 1;
    const unit: Unit = { owner: token, done: false };
    try {
      return { admitted: true, value: await scope.run(unit, fn) };
    } finally {
      unit.done = true;
      inFlight -= 1;
      if (inFlight === 0) void maybeAck();
    }
  }

  return {
    memberId,
    start,
    stop,
    stopSync,
    check,
    admit,
    closed: () => phase !== "open",
    inAdmitted: insideLiveUnit,
    state: () => ({ phase, fenceId, inFlight, ackedId, error }),
  };
}
