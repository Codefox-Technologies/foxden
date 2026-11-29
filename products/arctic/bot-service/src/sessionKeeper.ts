import type { BotAccount } from "./profile.js";

/**
 * Keeps the notetaker's accounts signed in without a person.
 *
 * Providers expire or revoke a sign-in on their own schedule, and the first
 * anyone usually noticed was a meeting failing at the door. This checks each
 * account on a timer while the profile is idle, and when one has gone signed
 * out it re-authenticates itself with the stored credentials (the same driver
 * Connect uses, run headless). The mid-join wall still covers an expiry that
 * happens during a call; this keeps it from getting that far.
 *
 * The scheduling half is pure (dueForCheck / recordOutcome) so the cadence and
 * the backoff are testable without a browser; the class drives it from injected
 * dependencies, so the orchestration is testable without one either. The real
 * wiring (probe, re-auth, the busy check) lives in server.ts.
 *
 * Discipline, like everywhere credentials are handled here: a re-auth is one
 * attempt behind a backoff, never a tight retry that could lock the account,
 * and a sign-in that needs a person (captcha, SSO, no stored password) backs
 * off and is surfaced rather than hammered.
 */

/** What one check concluded. */
export type Outcome =
  | "fresh" // the session was already good
  | "reauthed" // it was signed out and we signed it back in
  | "needs_person" // signed out and we can't fix it unattended (no creds, captcha, SSO)
  | "error" // a transient failure (couldn't tell, launch failed); retried with backoff
  | "busy"; // the profile was in use (a meeting or a live Connect); not actually checked

export interface AccountState {
  lastOutcome: Outcome | "unknown";
  lastCheckAt: number; // 0 = never actually checked
  consecutiveErrors: number;
  /** The earliest this account should be looked at again. */
  nextEligibleAt: number;
}

export interface Tunables {
  /** Gap between checks once the session is healthy. */
  intervalMs: number;
  /** Short retry when the profile was busy (nothing was checked). */
  busyRetryMs: number;
  /** First transient-error backoff; doubles each consecutive error up to the cap. */
  baseBackoffMs: number;
  /** Backoff cap, and the cooldown after a "needs a person" result. */
  maxBackoffMs: number;
}

export const DEFAULT_TUNABLES: Tunables = {
  intervalMs: 15 * 60_000,
  busyRetryMs: 60_000,
  baseBackoffMs: 5 * 60_000,
  maxBackoffMs: 60 * 60_000,
};

export function initialState(): AccountState {
  return { lastOutcome: "unknown", lastCheckAt: 0, consecutiveErrors: 0, nextEligibleAt: 0 };
}

/** Whether this account is due to be looked at now. */
export function dueForCheck(s: AccountState, now: number): boolean {
  return now >= s.nextEligibleAt;
}

/** Fold one outcome into the account's state, setting when it may be looked at next. */
export function recordOutcome(s: AccountState, outcome: Outcome, now: number, t: Tunables): AccountState {
  switch (outcome) {
    case "busy":
      // Nothing was checked; try again soon without touching the error count.
      return { ...s, lastOutcome: "busy", nextEligibleAt: now + t.busyRetryMs };
    case "fresh":
    case "reauthed":
      return { lastOutcome: outcome, lastCheckAt: now, consecutiveErrors: 0, nextEligibleAt: now + t.intervalMs };
    case "needs_person":
      // A person has to act (reconnect, add a key). Re-checking sooner just
      // spins, so wait a full cooldown; it still recovers on its own if they fix it.
      return { lastOutcome: "needs_person", lastCheckAt: now, consecutiveErrors: 0, nextEligibleAt: now + t.maxBackoffMs };
    case "error": {
      const errors = s.consecutiveErrors + 1;
      const delay = Math.min(t.baseBackoffMs * 2 ** (errors - 1), t.maxBackoffMs);
      return { lastOutcome: "error", lastCheckAt: now, consecutiveErrors: errors, nextEligibleAt: now + delay };
    }
  }
}

export interface KeeperDeps {
  /** The accounts worth maintaining on this box (connected, or holding stored creds). */
  accounts: () => BotAccount[];
  /**
   * Atomically reserve the profile for a check, or return false if it is busy
   * (a meeting or a live Connect, or, for an account on the shared volume,
   * another replica checking it). Taking the reservation must, on the same
   * synchronous tick, make meeting admission refuse, since otherwise a meeting could
   * start mid-probe and collide on the Chromium profile lock. Always paired with
   * `release` for the same account in a finally.
   */
  reserve: (account: BotAccount) => boolean;
  release: (account: BotAccount) => void;
  /** Pull a newer profile another instance may have refreshed, before judging this one. */
  importMaster: (account: BotAccount) => Promise<void>;
  /** true = signed in, false = signed out, null = couldn't tell. */
  probe: (account: BotAccount) => Promise<boolean | null>;
  /** Whether a stored password (and email) is on hand to sign this account back in. */
  hasCreds: (account: BotAccount) => boolean;
  /** Sign the account back in, unattended. */
  reauth: (account: BotAccount) => Promise<Outcome>;
  now: () => number;
  log: (msg: string) => void;
}

export class SessionKeeper {
  private readonly state = new Map<BotAccount, AccountState>();
  private timer: ReturnType<typeof setInterval> | null = null;
  // One pass can outlive the poll interval (a re-auth runs up to its deadline),
  // so a guard keeps setInterval from overlapping two passes.
  private ticking = false;

  constructor(
    private readonly deps: KeeperDeps,
    private readonly tunables: Tunables = DEFAULT_TUNABLES,
    /** How often to wake and look for anything due. The per-account cadence is the tunables'. */
    private readonly pollMs = 60_000,
  ) {}

  /** A snapshot for /health and the Connect page (never any credential). */
  status(): Record<string, { outcome: AccountState["lastOutcome"]; lastCheckAt: number; nextEligibleAt: number }> {
    const out: Record<string, { outcome: AccountState["lastOutcome"]; lastCheckAt: number; nextEligibleAt: number }> = {};
    for (const [account, s] of this.state) {
      out[account] = { outcome: s.lastOutcome, lastCheckAt: s.lastCheckAt, nextEligibleAt: s.nextEligibleAt };
    }
    return out;
  }

  /** Forget an account's last verdict, so it reads as unchecked and is looked at on the next pass. */
  forget(account: BotAccount): void {
    this.state.delete(account);
  }

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      this.tick().catch((err) => this.deps.log(`[keeper] pass failed: ${err instanceof Error ? err.message : String(err)}`));
    }, this.pollMs);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** One pass over the accounts, acting only on those due and only while idle. */
  async tick(): Promise<void> {
    if (this.ticking) return; // a previous pass (a slow re-auth) is still running
    this.ticking = true;
    try {
      for (const account of this.deps.accounts()) {
        const prev = this.state.get(account) ?? initialState();
        if (!dueForCheck(prev, this.deps.now())) continue;
        const outcome = await this.checkOne(account);
        this.state.set(account, recordOutcome(prev, outcome, this.deps.now(), this.tunables));
        if (outcome !== "fresh") this.deps.log(`[keeper] ${account}: ${outcome}`);
      }
    } finally {
      this.ticking = false;
    }
  }

  private async checkOne(account: BotAccount): Promise<Outcome> {
    // Reserve the profile for the whole probe-and-reauth; a meeting starting in
    // between would otherwise collide on the Chromium lock.
    if (!this.deps.reserve(account)) return "busy";
    try {
      await this.deps.importMaster(account);
      const live = await this.deps.probe(account);
      if (live === true) return "fresh";
      if (live === null) return "error"; // couldn't determine, treat as transient
      if (!this.deps.hasCreds(account)) return "needs_person";
      // One typed sign-in per cooldown: a re-auth that failed is not retried on the short error backoff, because
      // every retry types the password again and Google locks an account that does that (AGENTS.md, one attempt).
      const outcome = await this.deps.reauth(account);
      return outcome === "error" ? "needs_person" : outcome;
    } catch {
      return "error";
    } finally {
      this.deps.release(account);
    }
  }
}
