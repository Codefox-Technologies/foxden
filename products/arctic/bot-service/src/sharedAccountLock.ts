import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";
import { config } from "./config.js";
import type { BotAccount } from "./profile.js";

/**
 * One sign-in at a time, across every bot-service replica, on an account whose
 * profile sits on the shared volume.
 *
 * The Zoom and Teams profiles live on the volume every replica mounts
 * (config.zoomProfileDir, config.teamsProfileDir), and the session keeper on
 * each replica checks them on the same cadence. Its reservation (server.ts
 * keeperHold) and `connectActive()` only see their own replica, so when a
 * session lapsed every idle replica probed it, read it signed out and opened
 * its own re-auth browser on the one profile within the same second. Two or
 * three Chromes on one user-data-dir corrupt its cookie store, and the account
 * sees as many sign-ins at once. Chrome's own SingletonLock does not stop it
 * across containers: each replica judges the lock's pid in its own PID
 * namespace, finds no such process, and clears it (profile.ts clearStaleLock).
 *
 * So the keeper's probe and re-auth, and a person's Connect, take this lease
 * first: an atomic mkdir on the shared volume, with the holder and an expiry
 * written inside. A replica that finds it held backs off (the keeper reads it
 * as busy, Connect refuses). A lease is only broken once it has expired, so a
 * replica that died holding one blocks the account for at most the hold it
 * declared, never for good.
 */

export type SharedAccount = "zoom" | "teams";

/** The lease directories' name prefix; the master mirror (profile.ts) leaves these alone. */
export const SHARED_LOCK_PREFIX = ".signin-lock-";

/** A lease directory whose holder never got written (it died in between) is broken after this long. */
const UNWRITTEN_LEASE_MS = 30_000;

interface Lease {
  holder: string;
  until: number;
}

/** The leases this process holds: the token it wrote into each. */
const held = new Map<BotAccount, string>();

export function isSharedAccount(account: BotAccount): account is SharedAccount {
  return account === "zoom" || account === "teams";
}

function leaseDir(account: BotAccount): string {
  return join(config.masterProfileDir, `${SHARED_LOCK_PREFIX}${account}`);
}

function readLease(dir: string): Lease | null {
  try {
    const lease = JSON.parse(readFileSync(join(dir, "lease"), "utf8")) as Partial<Lease>;
    return typeof lease.holder === "string" && typeof lease.until === "number"
      ? { holder: lease.holder, until: lease.until }
      : null;
  } catch {
    return null;
  }
}

/** Whether a lease directory may be broken: its lease expired, or it was never written and is old. */
function expired(dir: string, now: number): boolean {
  const lease = readLease(dir);
  if (lease) return lease.until < now;
  try {
    return now - statSync(dir).mtimeMs > UNWRITTEN_LEASE_MS;
  } catch {
    return true; // already gone
  }
}

/**
 * Take the account's lease for up to `holdMs`, or false when anyone holds it
 * (another replica, or another holder in this one). Synchronous, so the
 * keeper's reservation stays a single tick of the event loop.
 */
export function tryLockSharedAccount(account: BotAccount, holdMs: number, now = Date.now()): boolean {
  if (held.has(account)) return false;
  const dir = leaseDir(account);
  try {
    mkdirSync(config.masterProfileDir, { recursive: true });
  } catch {
    /* the mkdir below reports what is wrong */
  }
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      mkdirSync(dir);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EEXIST" || attempt > 0 || !expired(dir, now)) return false;
      // Expired: move it aside first. A rename is atomic, so of two replicas
      // breaking the same lease only one gets it; the other finds it gone.
      const aside = `${dir}.expired-${randomUUID()}`;
      try {
        renameSync(dir, aside);
      } catch {
        return false;
      }
      rmSync(aside, { recursive: true, force: true });
      continue;
    }
    const token = `${hostname()}-${process.pid}-${randomUUID()}`;
    try {
      writeFileSync(join(dir, "lease"), JSON.stringify({ holder: token, until: now + holdMs } satisfies Lease));
    } catch {
      rmSync(dir, { recursive: true, force: true });
      return false;
    }
    // A replica that read the old lease as expired could have moved this new
    // one aside in the instant after the mkdir; only a lease that still names
    // this holder is ours.
    if (readLease(dir)?.holder !== token) return false;
    held.set(account, token);
    return true;
  }
  return false;
}

/**
 * Re-stamp a lease this process holds so it runs `holdMs` from now. A holder
 * stamps its hold when it takes the lease; one whose setup ran long renews it
 * once the work it covers has a known length. False when the lease is not
 * ours any more (it expired and was taken over), in which case nothing is
 * written.
 *
 * The new lease goes in by rename, so a replica reading it never sees a
 * half-written file (which `expired` would judge by the directory's age).
 */
export function renewSharedAccount(account: BotAccount, holdMs: number, now = Date.now()): boolean {
  const token = held.get(account);
  if (!token) return false;
  const dir = leaseDir(account);
  if (readLease(dir)?.holder !== token) return false;
  const tmp = join(dir, `lease.${randomUUID()}`);
  try {
    writeFileSync(tmp, JSON.stringify({ holder: token, until: now + holdMs } satisfies Lease));
    renameSync(tmp, join(dir, "lease"));
  } catch {
    rmSync(tmp, { force: true });
    return false;
  }
  return true;
}

/** Give the lease back. Never removes one this process does not hold. */
export function unlockSharedAccount(account: BotAccount): void {
  const token = held.get(account);
  if (!token) return;
  held.delete(account);
  const dir = leaseDir(account);
  // Held past its expiry and taken over: it is someone else's now.
  if (readLease(dir)?.holder !== token) return;
  rmSync(dir, { recursive: true, force: true });
}
