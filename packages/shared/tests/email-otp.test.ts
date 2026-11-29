import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  EMAIL_OTP_POLICY,
  generateOtpCode,
  issueEmailOtp,
  otpEntry,
  sameOtpHash,
  secondsUntil,
  verifyEmailOtp,
  type EmailOtpChallenge,
  type EmailOtpPolicy,
  type EmailOtpStore,
} from "../src/auth/email-otp.ts";

/** One subject's codes in memory, with each port step as atomic as the products' SQL. */
function memoryStore(mode: "delete" | "expire") {
  const rows: EmailOtpChallenge[] = [];
  const store: EmailOtpStore & { rows: EmailOtpChallenge[] } = {
    rows,
    async lockedUntil(now) {
      const locks = rows.map((r) => r.lockedUntil).filter((d): d is Date => !!d && d > now);
      return locks.sort((a, b) => b.getTime() - a.getTime())[0] ?? null;
    },
    async newest() {
      return rows.at(-1) ?? null;
    },
    async countIssuedSince(since) {
      return rows.filter((r) => r.issuedAt > since).length;
    },
    async supersede(now, next) {
      const live = rows.filter((r) => r.consumedAt === null);
      const retired = live.map((r) => ({ attemptCount: r.attemptCount, expiresAt: r.expiresAt }));
      if (mode === "delete") for (const r of live) rows.splice(rows.indexOf(r), 1);
      else for (const r of live) if (r.expiresAt > now) r.expiresAt = now;
      rows.push({ ...next(retired), consumedAt: null, lockedUntil: null });
    },
    async recordFailure(id, { maxAttempts, lockAt }) {
      const r = rows.find((x) => x.id === id);
      if (!r) return null;
      r.attemptCount += 1;
      if (r.attemptCount >= maxAttempts) r.lockedUntil = lockAt;
      return { attemptCount: r.attemptCount, lockedUntil: r.lockedUntil };
    },
    async consume(id, now) {
      const r = rows.find((x) => x.id === id);
      if (!r || r.consumedAt) return false;
      r.consumedAt = now;
      return true;
    },
  };
  return store;
}

let n = 0;
const newId = () => `otp_${++n}`;
const sha = (_id: string, code: string) => createHash("sha256").update(code).digest("hex");
const at = (ms: number) => new Date(Date.UTC(2026, 10, 4) + ms);
const MIN = 60_000;
const wrong = (code: string) => String((Number(code) + 1) % 1_000_000).padStart(6, "0");

async function issue(store: EmailOtpStore, now: Date, policy: EmailOtpPolicy = EMAIL_OTP_POLICY) {
  const r = await issueEmailOtp({ store, policy, newId, hash: sha, now });
  if (!r.ok || !r.sent) throw new Error(`expected a code, got ${JSON.stringify(r)}`);
  return r;
}
const verify = (store: EmailOtpStore, entered: string, now: Date, policy: EmailOtpPolicy = EMAIL_OTP_POLICY) =>
  verifyEmailOtp({ store, policy, entered, hash: sha, now });

describe("the §9 policy", () => {
  it("is the ruleset the products wrote three times: 6 digits, 10 minutes, 5 tries, a 15-minute lockout, an hour verified", () => {
    expect(EMAIL_OTP_POLICY).toMatchObject({ codeLength: 6, ttlMs: 10 * MIN, maxAttempts: 5, lockoutMs: 15 * MIN, verifiedWindowMs: 60 * MIN, inheritAttempts: true });
    expect(Object.isFrozen(EMAIL_OTP_POLICY)).toBe(true);
  });
});

describe("codes", () => {
  it("are 6 digits with leading zeros kept, drawn from the whole space", () => {
    expect(generateOtpCode(6, () => 42)).toBe("000042");
    expect(generateOtpCode(6, () => 999_999)).toBe("999999");
    let max = 0;
    generateOtpCode(6, (m) => ((max = m), 0));
    expect(max).toBe(1_000_000);
    expect(generateOtpCode()).toMatch(/^\d{6}$/);
    expect(() => generateOtpCode(2)).toThrow(RangeError);
  });

  it("read an entry with spaces, and nothing that is not exactly the digits", () => {
    expect(otpEntry(" 123 456 ")).toBe("123456");
    expect(otpEntry("12345")).toBeNull();
    expect(otpEntry("12345a")).toBeNull();
    expect(otpEntry("١٢٣٤٥٦")).toBeNull();
  });

  it("timing attack: hashes are compared in constant time, and a different length is unequal rather than a throw", () => {
    expect(sameOtpHash("abc", "abc")).toBe(true);
    expect(sameOtpHash("abc", "abd")).toBe(false);
    expect(sameOtpHash("abc", "abcd")).toBe(false);
    expect(secondsUntil(at(1500), at(0))).toBe(2);
  });
});

describe("issue and verify", () => {
  it("a right code verifies once; replay: the same code a second time is refused", async () => {
    const store = memoryStore("delete");
    const { code, expiresAt } = await issue(store, at(0));
    expect(expiresAt).toEqual(at(10 * MIN));
    expect(await verify(store, code, at(MIN))).toMatchObject({ ok: true });
    expect(await verify(store, code, at(MIN + 1))).toEqual({ ok: false, reason: "expired" });
  });

  it("an expired code is refused, and counts nothing", async () => {
    const store = memoryStore("delete");
    const { code } = await issue(store, at(0));
    expect(await verify(store, code, at(10 * MIN))).toEqual({ ok: false, reason: "expired" });
    expect(await verify(store, wrong(code), at(11 * MIN))).toEqual({ ok: false, reason: "expired" });
    expect(store.rows[0]!.attemptCount).toBe(0);
  });

  it("brute force: the fifth wrong entry locks for 15 minutes, once, and a locked subject refuses even the right code", async () => {
    const store = memoryStore("delete");
    const { code } = await issue(store, at(0));
    for (let i = 1; i <= 4; i++) {
      expect(await verify(store, wrong(code), at(i))).toEqual({ ok: false, reason: "incorrect", attemptsRemaining: 5 - i });
    }
    const fifth = await verify(store, wrong(code), at(5));
    expect(fifth).toMatchObject({ ok: false, reason: "locked", justLocked: true, attempts: 5, lockedUntil: at(5 + 15 * MIN) });
    const sixth = await verify(store, code, at(6));
    expect(sixth).toMatchObject({ ok: false, reason: "locked", justLocked: false });
    // The lockout also blocks asking for a new code, so it cannot be waited out by re-requesting.
    expect(await issueEmailOtp({ store, policy: EMAIL_OTP_POLICY, newId, hash: sha, now: at(7) })).toMatchObject({ ok: false, reason: "locked" });
  });

  it("budget reset: asking again never buys fresh attempts while the old code is live (inheritAttempts)", async () => {
    const store = memoryStore("delete");
    const first = await issue(store, at(0));
    for (let i = 1; i <= 4; i++) await verify(store, wrong(first.code), at(i));
    const second = await issue(store, at(10));
    expect(store.rows).toHaveLength(1);
    expect(await verify(store, first.code, at(11))).toMatchObject({ ok: false, reason: "locked", justLocked: true });
    expect(await verify(store, second.code, at(12))).toMatchObject({ ok: false, reason: "locked" });
  });

  it("an expired code's count does not pass on: a subject that served a lockout can be locked out again", async () => {
    const store = memoryStore("delete");
    const first = await issue(store, at(0));
    for (let i = 1; i <= 4; i++) await verify(store, wrong(first.code), at(i));
    const later = await issue(store, at(11 * MIN));
    expect(store.rows.at(-1)!.attemptCount).toBe(0);
    expect(await verify(store, later.code, at(12 * MIN))).toMatchObject({ ok: true });
  });

  it("only the newest code works: the one it replaced is refused", async () => {
    const store = memoryStore("expire");
    const first = await issue(store, at(0));
    const second = await issue(store, at(MIN));
    expect(await verify(store, first.code, at(2 * MIN))).toMatchObject({ ok: false, reason: "incorrect" });
    expect(await verify(store, second.code, at(2 * MIN))).toMatchObject({ ok: true });
  });

  it("race: two right entries at once spend the code once", async () => {
    const store = memoryStore("delete");
    const { code } = await issue(store, at(0));
    const results = await Promise.all([verify(store, code, at(1)), verify(store, code, at(1))]);
    expect(results.filter((r) => r.ok)).toHaveLength(1);
  });
});

describe("Pampas' extra limits, as options", () => {
  const PAMPAS: EmailOtpPolicy = { ...EMAIL_OTP_POLICY, inheritAttempts: false, reissueCooldownMs: MIN, maxPerWindow: { count: 6, windowMs: 24 * 60 * MIN } };

  it("inside the 60-second cooldown answers the live code's expiry and sends nothing", async () => {
    const store = memoryStore("expire");
    const first = await issue(store, at(0), PAMPAS);
    expect(await issueEmailOtp({ store, policy: PAMPAS, newId, hash: sha, now: at(30_000) })).toEqual({ ok: true, sent: false, expiresAt: first.expiresAt });
    expect(store.rows).toHaveLength(1);
    expect((await issueEmailOtp({ store, policy: PAMPAS, newId, hash: sha, now: at(61_000) })).ok).toBe(true);
    expect(store.rows).toHaveLength(2);
  });

  it("mail bombing: at most 6 codes in a rolling day, sent or not", async () => {
    const store = memoryStore("expire");
    for (let i = 0; i < 6; i++) await issue(store, at(i * 2 * MIN), PAMPAS);
    expect(await issueEmailOtp({ store, policy: PAMPAS, newId, hash: sha, now: at(13 * MIN) })).toEqual({ ok: false, reason: "limit" });
    expect((await issueEmailOtp({ store, policy: PAMPAS, newId, hash: sha, now: at(24 * 60 * MIN + MIN) })).ok).toBe(true);
  });

  it("a new code starts at zero attempts when inheritAttempts is off (the day cap is the bound)", async () => {
    const store = memoryStore("expire");
    const first = await issue(store, at(0), PAMPAS);
    for (let i = 1; i <= 4; i++) await verify(store, wrong(first.code), at(i), PAMPAS);
    await issue(store, at(2 * MIN), PAMPAS);
    expect(store.rows.at(-1)!.attemptCount).toBe(0);
  });

  it("refuses to run a window cap without a way to count", async () => {
    const store = memoryStore("expire");
    delete (store as Partial<EmailOtpStore>).countIssuedSince;
    await expect(issueEmailOtp({ store, policy: PAMPAS, newId, hash: sha, now: at(0) })).rejects.toThrow(/countIssuedSince/);
  });
});
