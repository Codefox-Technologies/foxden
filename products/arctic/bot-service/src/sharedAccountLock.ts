import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";
import { config } from "./config.js";
import type { BotAccount } from "./profile.js";

/**
 * One sign-in at a time across every replica, on an account whose profile sits on the shared volume. Two
 * Chromes on one user-data-dir corrupt its cookie store, and Chrome's own lock does not stop them: each
 * container judges the pid in its own namespace and clears it.
 * The lease is an atomic mkdir with the holder and an expiry inside. It is broken only once expired, so a
 * replica that died blocks the account for at most the hold it declared.
 */

export type SharedAccount = "zoom" | "teams";

/** The master mirror (profile.ts) leaves these alone. */
export const SHARED_LOCK_PREFIX = ".signin-lock-";

/** A lease whose holder was never written (it died in between) is broken after this long. */
const UNWRITTEN_LEASE_MS = 30_000;

interface Lease {
  holder: string;
  until: number;
}

const held = new Map<string, string>();

export function isSharedAccount(account: BotAccount): account is SharedAccount {
  return account === "zoom" || account === "teams";
}

function leaseDir(account: string): string {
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

/** Its lease expired, or it was never written and is old. */
function expired(dir: string, now: number): boolean {
  const lease = readLease(dir);
  if (lease) return lease.until < now;
  try {
    return now - statSync(dir).mtimeMs > UNWRITTEN_LEASE_MS;
  } catch {
    return true; // already gone
  }
}

/** False when anyone holds it. Synchronous, so the keeper's reservation stays one tick of the event loop. */
export function tryLockSharedAccount(account: string, holdMs: number, now = Date.now()): boolean {
  if (held.has(account)) return false;
  const dir = leaseDir(account);
  try {
    mkdirSync(config.masterProfileDir, { recursive: true });
  } catch {
    /* The mkdir below reports what is wrong. */
  }
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      mkdirSync(dir);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EEXIST" || attempt > 0 || !expired(dir, now)) return false;
      // Move it aside first: a rename is atomic, so of two replicas breaking the same lease only one gets it.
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
    // Another replica that read the old lease as expired could have moved this new one aside; only a lease that
    // still names this holder is ours.
    if (readLease(dir)?.holder !== token) return false;
    held.set(account, token);
    return true;
  }
  return false;
}

/**
 * False when it expired and was taken over, and then nothing is written. The new lease goes in by rename, so a
 * reader never sees a half-written file.
 */
export function renewSharedAccount(account: string, holdMs: number, now = Date.now()): boolean {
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

/** Never removes one this process does not hold. */
export function unlockSharedAccount(account: string): void {
  const token = held.get(account);
  if (!token) return;
  held.delete(account);
  const dir = leaseDir(account);
  // Expired and taken over: it is someone else's now.
  if (readLease(dir)?.holder !== token) return;
  rmSync(dir, { recursive: true, force: true });
}
