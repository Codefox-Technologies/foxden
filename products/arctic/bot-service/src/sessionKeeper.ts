import type { BotAccount } from "./profile.js";

/**
 * Checks each account on a timer while the profile is idle, and signs a lapsed one back in with the stored
 * credentials. A re-auth is one attempt behind a backoff, never a tight retry that could lock the account; one
 * that needs a person is surfaced, not hammered.
 */

export type Outcome =
  | "fresh" // the session was already good
  | "reauthed" // it was signed out and we signed it back in
  | "needs_person" // Signed out, and not fixable unattended (no credentials, a captcha, SSO).
  | "error" // Transient (could not tell, launch failed); retried with backoff.
  | "busy"; // The profile was in use, so nothing was checked.

export interface AccountState {
  lastOutcome: Outcome | "unknown";
  lastCheckAt: number; // 0 means never checked.
  consecutiveErrors: number;
  nextEligibleAt: number;
}

export interface Tunables {
  /** Between checks of a healthy session. */
  intervalMs: number;
  busyRetryMs: number;
  /** Doubles with each consecutive error, up to the cap. */
  baseBackoffMs: number;
  /** Also the cooldown after a "needs a person" result. */
  maxBackoffMs: number;
}

export const DEFAULT_TUNABLES: Tunables = {
  intervalMs: 15 * 60_000,
  busyRetryMs: 60_000,
  baseBackoffMs: 5 * 60_000,
  maxBackoffMs: 60 * 60_000,
};

function initialState(): AccountState {
  return { lastOutcome: "unknown", lastCheckAt: 0, consecutiveErrors: 0, nextEligibleAt: 0 };
}

function dueForCheck(s: AccountState, now: number): boolean {
  return now >= s.nextEligibleAt;
}

function recordOutcome(s: AccountState, outcome: Outcome, now: number, t: Tunables): AccountState {
  switch (outcome) {
    case "busy":
      // Nothing was checked: try again soon, and leave the error count.
      return { ...s, lastOutcome: "busy", nextEligibleAt: now + t.busyRetryMs };
    case "fresh":
    case "reauthed":
      return { lastOutcome: outcome, lastCheckAt: now, consecutiveErrors: 0, nextEligibleAt: now + t.intervalMs };
    case "needs_person":
      // A person has to act, so wait a full cooldown; it still recovers by itself if they fix it.
      return { lastOutcome: "needs_person", lastCheckAt: now, consecutiveErrors: 0, nextEligibleAt: now + t.maxBackoffMs };
    case "error": {
      const errors = s.consecutiveErrors + 1;
      const delay = Math.min(t.baseBackoffMs * 2 ** (errors - 1), t.maxBackoffMs);
      return { lastOutcome: "error", lastCheckAt: now, consecutiveErrors: errors, nextEligibleAt: now + delay };
    }
  }
}

export interface KeeperDeps {
  accounts: () => BotAccount[];
  /**
   * False when a meeting, a Connect or another replica holds the profile. Reserving must make meeting admission
   * refuse in the same synchronous tick, or a meeting could start mid-probe and collide on the profile lock.
   * Always paired with `release` in a finally.
   */
  reserve: (account: BotAccount) => boolean;
  release: (account: BotAccount) => void;
  /** Pull a newer profile from another instance before judging this one. */
  importMaster: (account: BotAccount) => Promise<void>;
  /** Null: could not tell. */
  probe: (account: BotAccount) => Promise<boolean | null>;
  hasCreds: (account: BotAccount) => boolean;
  reauth: (account: BotAccount) => Promise<Outcome>;
  onConfirmed?: (account: BotAccount, outcome: "fresh" | "reauthed") => void;
  now: () => number;
  log: (msg: string) => void;
}

export class SessionKeeper {
  private readonly state = new Map<BotAccount, AccountState>();
  private timer: ReturnType<typeof setInterval> | null = null;
  // A re-auth can outlive the poll interval: no two passes may overlap.
  private ticking = false;

  constructor(
    private readonly deps: KeeperDeps,
    private readonly tunables: Tunables = DEFAULT_TUNABLES,
    private readonly pollMs = 60_000,
  ) {}

  /** Never any credential. */
  status(): Record<string, { outcome: AccountState["lastOutcome"]; lastCheckAt: number; nextEligibleAt: number }> {
    const out: Record<string, { outcome: AccountState["lastOutcome"]; lastCheckAt: number; nextEligibleAt: number }> = {};
    for (const [account, s] of this.state) {
      out[account] = { outcome: s.lastOutcome, lastCheckAt: s.lastCheckAt, nextEligibleAt: s.nextEligibleAt };
    }
    return out;
  }

  /** It reads as unchecked and is looked at on the next pass. */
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
        if (outcome === "fresh" || outcome === "reauthed") this.deps.onConfirmed?.(account, outcome);
      }
    } finally {
      this.ticking = false;
    }
  }

  private async checkOne(account: BotAccount): Promise<Outcome> {
    // For the whole probe and re-auth: a meeting starting in between would collide on the Chromium lock.
    if (!this.deps.reserve(account)) return "busy";
    try {
      await this.deps.importMaster(account);
      const live = await this.deps.probe(account);
      if (live === true) return "fresh";
      if (live === null) return "error";
      if (!this.deps.hasCreds(account)) return "needs_person";
      // One typed sign-in per cooldown: a failed re-auth is not retried on the short error backoff, because every
      // retry types the password again and Google locks an account for that.
      const outcome = await this.deps.reauth(account);
      return outcome === "error" ? "needs_person" : outcome;
    } catch {
      return "error";
    } finally {
      this.deps.release(account);
    }
  }
}
