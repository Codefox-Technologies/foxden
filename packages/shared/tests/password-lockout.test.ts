import { describe, expect, it } from "vitest";
import { LOCKOUT_WINDOW_MS, MemoryLockoutStore, PasswordLockout, type LockoutStore } from "../src/auth/password-lockout.ts";

const T0 = 1_700_000_000_000;

async function fail(l: PasswordLockout, n: number, email: string, ip: string, at = T0) {
  for (let i = 0; i < n; i++) await l.recordFailure(email, ip, at + i);
}

/**
 * The attacks: one machine guessing one account (pair), a guesser rotating IPs
 * or forging the forwarded header (address-wide), one IP spraying many
 * accounts (IP-wide), and a guesser resetting the address count by signing in
 * to an account they hold. Lifted from Arctic with its tests.
 */
describe("PasswordLockout", () => {
  it("locks an email + IP pair after five failures, and says for how long", async () => {
    const l = new PasswordLockout();
    await fail(l, 4, "a@x.com", "1.1.1.1");
    expect((await l.check("a@x.com", "1.1.1.1", T0 + 10)).locked).toBe(false);
    await l.recordFailure("a@x.com", "1.1.1.1", T0 + 4);
    const lock = await l.check("a@x.com", "1.1.1.1", T0 + 10);
    expect(lock.locked).toBe(true);
    expect(lock.retryAfterSeconds).toBeGreaterThan(14 * 60);
    expect(lock.retryAfterSeconds).toBeLessThanOrEqual(15 * 60);
  });

  it("treats the address case-insensitively", async () => {
    const l = new PasswordLockout();
    await fail(l, 5, "A@X.com", "1.1.1.1");
    expect((await l.check("a@x.com", "1.1.1.1", T0 + 10)).locked).toBe(true);
  });

  it("unlocks once the window has passed", async () => {
    const l = new PasswordLockout();
    await fail(l, 5, "a@x.com", "1.1.1.1");
    expect((await l.check("a@x.com", "1.1.1.1", T0 + LOCKOUT_WINDOW_MS - 1)).locked).toBe(true);
    expect((await l.check("a@x.com", "1.1.1.1", T0 + LOCKOUT_WINDOW_MS + 10)).locked).toBe(false);
  });

  it("does not let one stranger lock a colleague out from a different address", async () => {
    const l = new PasswordLockout();
    await fail(l, 5, "a@x.com", "6.6.6.6");
    expect((await l.check("a@x.com", "6.6.6.6", T0 + 10)).locked).toBe(true);
    expect((await l.check("a@x.com", "1.1.1.1", T0 + 10)).locked).toBe(false);
  });

  it("locks the address everywhere once guesses come from many IPs", async () => {
    const l = new PasswordLockout();
    for (let i = 0; i < 20; i++) await l.recordFailure("a@x.com", `10.0.0.${i}`, T0 + i);
    expect((await l.check("a@x.com", "1.1.1.1", T0 + 30)).locked).toBe(true);
    expect((await l.check("b@x.com", "1.1.1.1", T0 + 30)).locked).toBe(false);
  });

  it("locks one IP spraying many accounts", async () => {
    const l = new PasswordLockout();
    for (let i = 0; i < 50; i++) await l.recordFailure(`u${i}@x.com`, "6.6.6.6", T0 + i);
    expect((await l.check("fresh@x.com", "6.6.6.6", T0 + 60)).locked).toBe(true);
    expect((await l.check("fresh@x.com", "1.1.1.1", T0 + 60)).locked).toBe(false);
  });

  it("a success clears its own pair but never the address-wide count", async () => {
    const l = new PasswordLockout({ pair: 5, email: 6, ip: 50 });
    await fail(l, 4, "a@x.com", "1.1.1.1");
    await l.recordSuccess("a@x.com", "1.1.1.1");
    await fail(l, 1, "a@x.com", "1.1.1.1", T0 + 100);
    expect((await l.check("a@x.com", "1.1.1.1", T0 + 200)).locked).toBe(false);
    // 5 failures still counted against the address; one more locks it.
    await l.recordFailure("a@x.com", "2.2.2.2", T0 + 300);
    expect((await l.check("a@x.com", "3.3.3.3", T0 + 400)).locked).toBe(true);
  });
});


describe("the store is a port", () => {
  it("an async store (a product's own table) sees exactly what the memory store sees", async () => {
    const mem = new MemoryLockoutStore();
    const asyncStore: LockoutStore = {
      live: async (k, n, w) => mem.live(k, n, w),
      add: async (k, n, w, keep) => mem.add(k, n, w, keep),
      clear: async (k) => mem.clear(k),
    };
    const l = new PasswordLockout(undefined, undefined, asyncStore);
    await fail(l, 5, "a@x.com", "1.1.1.1");
    expect((await l.check("a@x.com", "1.1.1.1", T0 + 10)).locked).toBe(true);
  });
});

/**
 * The attack the separate check and record steps leave open: the password is checked by argon2, which takes a
 * while, and a failure is counted only after it. Fifty guesses fired together all pass `check` before any of them
 * is counted, so the caps hold only against guesses made one after another. `begin` counts the attempt in the
 * same step that checks the lock.
 */
describe("PasswordLockout.begin: simultaneous guesses", () => {
  const slow = () => new Promise<void>((r) => setTimeout(r, 5));

  /** One guess as a sign-in does it: begin, a slow password check that is wrong, then the verdict. */
  async function guess(l: PasswordLockout, email: string, ip: string): Promise<boolean> {
    const attempt = await l.begin(email, ip, T0);
    if (attempt.locked) return false;
    try {
      await slow();
      await attempt.fail();
    } finally {
      attempt.release();
    }
    return true;
  }

  it("attack: fifty simultaneous guesses from one machine reach the password check five times, not fifty", async () => {
    const l = new PasswordLockout();
    const reached = await Promise.all(Array.from({ length: 50 }, () => guess(l, "a@x.com", "1.1.1.1")));
    expect(reached.filter(Boolean)).toHaveLength(5);
  });

  it("attack: fifty simultaneous guesses at one address from fifty machines reach the password check twenty times", async () => {
    const l = new PasswordLockout();
    const reached = await Promise.all(Array.from({ length: 50 }, (_, i) => guess(l, "a@x.com", `10.0.0.${i}`)));
    expect(reached.filter(Boolean)).toHaveLength(20);
  });

  it("holds with a store whose reads are asynchronous", async () => {
    const mem = new MemoryLockoutStore();
    const asyncStore: LockoutStore = {
      live: async (k, n, w) => {
        await slow();
        return mem.live(k, n, w);
      },
      add: async (k, n, w, keep) => mem.add(k, n, w, keep),
      clear: async (k) => mem.clear(k),
    };
    const l = new PasswordLockout(undefined, undefined, asyncStore);
    const reached = await Promise.all(Array.from({ length: 30 }, () => guess(l, "a@x.com", "1.1.1.1")));
    expect(reached.filter(Boolean)).toHaveLength(5);
  });

  it("a failure is counted exactly once: five wrong guesses lock the pair, as record-after-check did", async () => {
    const l = new PasswordLockout();
    for (let i = 0; i < 5; i++) expect(await guess(l, "a@x.com", "1.1.1.1")).toBe(true);
    expect((await l.check("a@x.com", "1.1.1.1", T0 + 10)).locked).toBe(true);
    expect(await guess(l, "a@x.com", "1.1.1.1")).toBe(false);
  });

  it("a correct password is not a failure: a hundred sign-ins never lock the pair, the address or the IP", async () => {
    const l = new PasswordLockout();
    for (let i = 0; i < 100; i++) {
      const attempt = await l.begin("a@x.com", "1.1.1.1", T0 + i);
      expect(attempt.locked).toBe(false);
      await attempt.succeed();
      attempt.release();
    }
    expect((await l.check("a@x.com", "1.1.1.1", T0 + 200)).locked).toBe(false);
    expect((await l.check("a@x.com", "2.2.2.2", T0 + 200)).locked).toBe(false);
  });

  it("an attempt that ends without a verdict (the sign-in threw) gives its place back and counts as nothing", async () => {
    const l = new PasswordLockout();
    for (let i = 0; i < 20; i++) {
      const attempt = await l.begin("a@x.com", "1.1.1.1", T0 + i);
      expect(attempt.locked).toBe(false);
      attempt.release();
    }
    expect((await l.check("a@x.com", "1.1.1.1", T0 + 100)).locked).toBe(false);
    // Releasing twice, or after a verdict, gives nothing back twice.
    const once = await l.begin("a@x.com", "1.1.1.1", T0 + 101);
    await once.fail();
    once.release();
    once.release();
    expect((await l.begin("a@x.com", "1.1.1.1", T0 + 102)).locked).toBe(false);
  });
});
