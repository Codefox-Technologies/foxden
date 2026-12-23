import { randomInt, timingSafeEqual } from "node:crypto";

/**
 * The emailed one-time code an outsider types to prove an address. The table and hash format stay the product's,
 * behind {@link EmailOtpStore}.
 * A failure is counted, and the lock set, by one conditional update ({@link EmailOtpStore.recordFailure}); a code
 * is spent by one conditional update ({@link EmailOtpStore.consume}). That is what stops these decisions racing.
 */

export interface EmailOtpPolicy {
  /** How long a code works. */
  ttlMs: number;
  /** Digits in a code. */
  codeLength: number;
  /** Wrong entries before the subject is locked out. */
  maxAttempts: number;
  /** How long a lockout lasts. It blocks asking for a code as well as entering one. */
  lockoutMs: number;
  /** How long a verified code counts as proof of the address. */
  verifiedWindowMs: number;
  /**
   * Whether a new code carries the wrong entries of the live one it replaces, so asking again never buys fresh
   * attempts. Off, {@link maxPerWindow} must be the bound instead. An expired code never passes its count on.
   */
  inheritAttempts: boolean;
  /** A request within this long of the live code's issue answers that code's expiry and sends nothing. */
  reissueCooldownMs?: number;
  /** At most this many codes per rolling window, sent or not. */
  maxPerWindow?: { count: number; windowMs: number };
}

/** A product adds its extra limits by spreading this. */
export const EMAIL_OTP_POLICY: Readonly<EmailOtpPolicy> = Object.freeze({
  ttlMs: 10 * 60_000,
  codeLength: 6,
  maxAttempts: 5,
  lockoutMs: 15 * 60_000,
  verifiedWindowMs: 60 * 60_000,
  inheritAttempts: true,
});

/** A fresh code: `length` uniformly random digits from the CSPRNG, leading zeros kept. */
export function generateOtpCode(length: number = EMAIL_OTP_POLICY.codeLength, draw: (max: number) => number = (max) => randomInt(0, max)): string {
  if (!Number.isInteger(length) || length < 4 || length > 12) throw new RangeError("generateOtpCode: length must be 4 to 12 digits");
  return String(draw(10 ** length)).padStart(length, "0");
}

/** What a person typed, as a code: whitespace dropped, then exactly `length` digits, or null. */
export function otpEntry(entered: string, length: number = EMAIL_OTP_POLICY.codeLength): string | null {
  const code = entered.replace(/\s+/g, "");
  return code.length === length && /^\d+$/.test(code) ? code : null;
}

/** Two stored hashes compared in constant time; different lengths are simply unequal. */
export function sameOtpHash(stored: string, given: string): boolean {
  const a = Buffer.from(stored);
  const b = Buffer.from(given);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Whole seconds from `now` until `then`, at least 1, for a `Retry-After` or a "try again in" line. */
export function secondsUntil(then: Date, now: Date): number {
  return Math.max(1, Math.ceil((then.getTime() - now.getTime()) / 1000));
}

/** A product maps its row onto this. */
export interface EmailOtpChallenge {
  id: string;
  codeHash: string;
  attemptCount: number;
  issuedAt: Date;
  expiresAt: Date;
  consumedAt: Date | null;
  lockedUntil: Date | null;
}

export interface NewEmailOtpChallenge {
  id: string;
  codeHash: string;
  attemptCount: number;
  issuedAt: Date;
  expiresAt: Date;
}

/** One subject's codes, in the product's own table. Every method is one statement or one transaction. */
export interface EmailOtpStore {
  /** The latest lockout still in force for the subject, or null. */
  lockedUntil(now: Date): Promise<Date | null>;
  /** The subject's newest code, in any state, or null. */
  newest(): Promise<EmailOtpChallenge | null>;
  /** Codes issued after `since`. Needed only under {@link EmailOtpPolicy.maxPerWindow}. */
  countIssuedSince?(since: Date): Promise<number>;
  /**
   * Retire every unconsumed code, then store the one `next` builds from what was retired. In one transaction where
   * possible, so two requests cannot both leave a live code.
   */
  supersede(now: Date, next: (retired: readonly { attemptCount: number; expiresAt: Date }[]) => NewEmailOtpChallenge): Promise<void>;
  /**
   * Count one wrong entry and, at `maxAttempts`, lock the subject until `lockAt`, in ONE conditional update, so
   * concurrent guesses cannot step past the lockout. Null when the code is gone.
   */
  recordFailure(challengeId: string, rule: { maxAttempts: number; lockAt: Date }): Promise<{ attemptCount: number; lockedUntil: Date | null } | null>;
  /** Spend this code if it is still unconsumed, in one conditional update; false when another entry spent it first. */
  consume(challengeId: string, now: Date): Promise<boolean>;
}

export type EmailOtpIssued =
  | { ok: true; sent: true; code: string; challengeId: string; expiresAt: Date }
  /** Inside the cooldown: the live code stands, nothing is sent. */
  | { ok: true; sent: false; expiresAt: Date }
  | { ok: false; reason: "locked"; lockedUntil: Date; retryAfterSeconds: number }
  | { ok: false; reason: "limit" };

/**
 * Refuses while locked before anything is retired, so a lockout survives a re-request. The caller sends `code` and
 * never stores it.
 */
export async function issueEmailOtp(opts: {
  store: EmailOtpStore;
  policy: EmailOtpPolicy;
  newId: () => string;
  hash: (challengeId: string, code: string) => string;
  now?: Date;
  draw?: (max: number) => number;
}): Promise<EmailOtpIssued> {
  const { store, policy } = opts;
  const now = opts.now ?? new Date();
  const lockedUntil = await store.lockedUntil(now);
  if (lockedUntil && lockedUntil > now) return { ok: false, reason: "locked", lockedUntil, retryAfterSeconds: secondsUntil(lockedUntil, now) };

  if (policy.reissueCooldownMs !== undefined) {
    const live = await store.newest();
    if (live && live.consumedAt === null && live.expiresAt > now && live.issuedAt.getTime() > now.getTime() - policy.reissueCooldownMs) {
      return { ok: true, sent: false, expiresAt: live.expiresAt };
    }
  }
  if (policy.maxPerWindow) {
    if (!store.countIssuedSince) throw new Error("issueEmailOtp: maxPerWindow needs store.countIssuedSince");
    const n = await store.countIssuedSince(new Date(now.getTime() - policy.maxPerWindow.windowMs));
    if (n >= policy.maxPerWindow.count) return { ok: false, reason: "limit" };
  }

  const challengeId = opts.newId();
  const code = generateOtpCode(policy.codeLength, opts.draw);
  const expiresAt = new Date(now.getTime() + policy.ttlMs);
  await store.supersede(now, (retired) => ({
    id: challengeId,
    codeHash: opts.hash(challengeId, code),
    attemptCount: policy.inheritAttempts ? retired.reduce((max, r) => (r.expiresAt > now ? Math.max(max, r.attemptCount) : max), 0) : 0,
    issuedAt: now,
    expiresAt,
  }));
  return { ok: true, sent: true, code, challengeId, expiresAt };
}

export type EmailOtpChecked =
  | { ok: true; challengeId: string }
  /** `justLocked` is true on the entry that caused the lockout, once: where a product records one aggregated failure. */
  | { ok: false; reason: "locked"; lockedUntil: Date; retryAfterSeconds: number; justLocked: boolean; attempts?: number }
  /** No live code: none was asked for, it expired, or it was spent (by this entry's twin, too). */
  | { ok: false; reason: "expired" }
  | { ok: false; reason: "incorrect"; attemptsRemaining: number };

/**
 * A locked subject accepts nothing, the right code included. A wrong entry counts against the code; a right one is
 * spent, once.
 */
export async function verifyEmailOtp(opts: {
  store: EmailOtpStore;
  policy: EmailOtpPolicy;
  entered: string;
  hash: (challengeId: string, code: string) => string;
  now?: Date;
}): Promise<EmailOtpChecked> {
  const { store, policy } = opts;
  const now = opts.now ?? new Date();
  const lockedUntil = await store.lockedUntil(now);
  if (lockedUntil && lockedUntil > now) {
    return { ok: false, reason: "locked", lockedUntil, retryAfterSeconds: secondsUntil(lockedUntil, now), justLocked: false };
  }
  const challenge = await store.newest();
  if (!challenge || challenge.consumedAt !== null || challenge.expiresAt <= now) return { ok: false, reason: "expired" };

  if (!sameOtpHash(challenge.codeHash, opts.hash(challenge.id, opts.entered))) {
    const lockAt = new Date(now.getTime() + policy.lockoutMs);
    const failed = await store.recordFailure(challenge.id, { maxAttempts: policy.maxAttempts, lockAt });
    if (!failed) return { ok: false, reason: "expired" };
    if (failed.lockedUntil && failed.lockedUntil > now) {
      return { ok: false, reason: "locked", lockedUntil: failed.lockedUntil, retryAfterSeconds: secondsUntil(failed.lockedUntil, now), justLocked: true, attempts: failed.attemptCount };
    }
    return { ok: false, reason: "incorrect", attemptsRemaining: Math.max(0, policy.maxAttempts - failed.attemptCount) };
  }
  return (await store.consume(challenge.id, now)) ? { ok: true, challengeId: challenge.id } : { ok: false, reason: "expired" };
}
