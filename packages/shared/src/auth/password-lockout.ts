/**
 * Counts FAILURES only, in a sliding window, at three grains:
 * - email + IP: 5 in 15 minutes.
 * - email, from anywhere: 20 in 15 minutes. Slows a guesser rotating IPs without letting one stranger lock a
 * colleague out with five tries.
 * - IP, any address: 50 in 15 minutes.
 * A success clears its pair, never the address-wide or IP-wide counts: a guesser holding one real account must not
 * reset them by signing in.
 * {@link MemoryLockoutStore} is right only for one app process; a product that scales out passes a {@link
 * LockoutStore} over its own table.
 */

export const LOCKOUT_WINDOW_MS = 15 * 60_000;
export const LOCKOUT_LIMITS = { pair: 5, email: 20, ip: 50 } as const;

export interface LockoutLimits {
  pair: number;
  email: number;
  ip: number;
}

/** Where failure timestamps are kept, keyed by an opaque string. */
export interface LockoutStore {
  /** The failures for `key` newer than `now - windowMs`, oldest first. */
  live(key: string, now: number, windowMs: number): Promise<number[]> | number[];
  /** Record one failure at `now`; the store may forget all but the newest `keep`. */
  add(key: string, now: number, windowMs: number, keep: number): Promise<void> | void;
  clear(key: string): Promise<void> | void;
}

const MAX_KEYS = 20_000;

/** The in-process store. Bounded, so rotating keys cannot grow it without limit. */
export class MemoryLockoutStore implements LockoutStore {
  private readonly failures = new Map<string, number[]>();

  live(key: string, now: number, windowMs: number): number[] {
    const all = this.failures.get(key);
    if (!all) return [];
    const kept = all.filter((t) => now - t < windowMs);
    if (kept.length) this.failures.set(key, kept);
    else this.failures.delete(key);
    return kept;
  }

  add(key: string, now: number, windowMs: number, keep: number): void {
    if (this.failures.size >= MAX_KEYS) this.prune(now, windowMs);
    const live = this.live(key, now, windowMs);
    live.push(now);
    this.failures.set(key, live.slice(-keep));
  }

  clear(key: string): void {
    this.failures.delete(key);
  }

  private prune(now: number, windowMs: number): void {
    for (const key of [...this.failures.keys()]) this.live(key, now, windowMs);
    // Still full of live keys: drop the oldest-inserted rather than grow.
    while (this.failures.size >= MAX_KEYS) {
      const first = this.failures.keys().next().value;
      if (first === undefined) break;
      this.failures.delete(first);
    }
  }
}

export interface LockoutCheck {
  locked: boolean;
  retryAfterSeconds: number;
}

/**
 * One guess in progress, from {@link PasswordLockout.begin}. Call `release()` in a `finally`, so a sign-in that
 * throws cannot keep its place. Each is safe to call more than once.
 */
export interface LockoutAttempt extends LockoutCheck {
  /** The password was wrong: count the failure. */
  fail(): Promise<void>;
  /** The password was right: clear this pair's failures. */
  succeed(): Promise<void>;
  /** Give the place back. Counts nothing, and does nothing once a verdict was given. */
  release(): void;
}

/** Shown to a guess turned away only because other guesses at the same account are still being checked. */
const IN_FLIGHT_RETRY_SECONDS = 5;

export class PasswordLockout {
  /** Per key. Memory only: this process is the one checking them. */
  private readonly inFlight = new Map<string, number>();

  private readonly limits: LockoutLimits;
  private readonly windowMs: number;
  private readonly store: LockoutStore;
  constructor(
    limits: LockoutLimits = LOCKOUT_LIMITS,
    windowMs = LOCKOUT_WINDOW_MS,
    store: LockoutStore = new MemoryLockoutStore(),
  ) {
    this.limits = limits;
    this.windowMs = windowMs;
    this.store = store;
  }

  private keys(email: string, ip: string): [string, number][] {
    const e = email.trim().toLowerCase();
    return [
      [`p\u0000${e}\u0000${ip}`, this.limits.pair],
      [`e\u0000${e}`, this.limits.email],
      [`i\u0000${ip}`, this.limits.ip],
    ];
  }

  /** Locked, and for how many seconds at most, before any password is checked. */
  async check(email: string, ip: string, now: number): Promise<LockoutCheck> {
    let retry = 0;
    for (const [key, limit] of this.keys(email, ip)) {
      const live = await this.store.live(key, now, this.windowMs);
      if (live.length >= limit) {
        // Unlocks when the oldest failure that keeps it at the limit ages out.
        const unlockAt = live[live.length - limit]! + this.windowMs;
        retry = Math.max(retry, Math.ceil((unlockAt - now) / 1000));
      }
    }
    return { locked: retry > 0, retryAfterSeconds: retry };
  }

  async recordFailure(email: string, ip: string, now: number): Promise<void> {
    // Only the newest `limit` failures can ever matter to `check`.
    for (const [key, limit] of this.keys(email, ip)) await this.store.add(key, now, this.windowMs, limit);
  }

  async recordSuccess(email: string, ip: string): Promise<void> {
    await this.store.clear(this.keys(email, ip)[0]![0]);
  }

  /**
   * Check the lock and take a place in one step. `check` then `recordFailure` would leave argon2 between the two, so
   * guesses fired together would all pass. A begun guess counts toward every cap.
   * The comparison with the guesses in flight and the taking of a place are one synchronous step: put no await
   * between them. A failure is counted before its place is given back, so the total never dips.
   */
  async begin(email: string, ip: string, now: number): Promise<LockoutAttempt> {
    const keys = this.keys(email, ip);
    const lives: number[][] = [];
    for (const [key] of keys) lives.push(await this.store.live(key, now, this.windowMs));

    let retry = 0;
    keys.forEach(([key, limit], i) => {
      const live = lives[i]!;
      const pending = this.inFlight.get(key) ?? 0;
      if (live.length + pending < limit) return;
      // Held only by guesses still being checked, it clears as they are decided.
      const wait =
        live.length >= limit ? Math.ceil((live[live.length - limit]! + this.windowMs - now) / 1000) : IN_FLIGHT_RETRY_SECONDS;
      retry = Math.max(retry, wait);
    });
    if (retry > 0) {
      return { locked: true, retryAfterSeconds: retry, fail: async () => {}, succeed: async () => {}, release: () => {} };
    }

    for (const [key] of keys) this.inFlight.set(key, (this.inFlight.get(key) ?? 0) + 1);
    let held = true;
    const release = (): void => {
      if (!held) return;
      held = false;
      for (const [key] of keys) {
        const left = (this.inFlight.get(key) ?? 1) - 1;
        if (left > 0) this.inFlight.set(key, left);
        else this.inFlight.delete(key);
      }
    };
    return {
      locked: false,
      retryAfterSeconds: 0,
      fail: async () => {
        if (!held) return;
        try {
          await this.recordFailure(email, ip, now);
        } finally {
          release();
        }
      },
      succeed: async () => {
        if (!held) return;
        try {
          await this.recordSuccess(email, ip);
        } finally {
          release();
        }
      },
      release,
    };
  }
}
