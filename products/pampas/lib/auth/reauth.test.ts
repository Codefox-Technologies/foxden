import { afterEach, describe, expect, it, vi } from "vitest";

/**
 * Pampas' step-up rule (FNC-547 over #3115): with Codefox on, a sensitive change waits for a fresh confirmation from
 * everybody, a password or a sign-in at Admin; with Codefox off, an account with no password is not asked for one.
 */
const codefox = vi.hoisted(() => ({ on: true }));
vi.mock("@/lib/db/client", () => ({ db: {} }));
vi.mock("@/lib/config/env", () => ({ codefoxAuthConfig: () => (codefox.on ? { origin: "https://auth.example.test" } : null) }));

const { stepUpSatisfied, reauthMethod } = await import("./reauth");

const now = new Date("2026-11-17T12:00:00Z");
const minutesAgo = (m: number) => new Date(now.getTime() - m * 60_000);

afterEach(() => {
  codefox.on = true;
});

describe("stepUpSatisfied", () => {
  it("asks a person signed in through Admin to confirm, until a fresh stamp is on the session", () => {
    const session = { id: "s1", reauthAt: null, codefoxSid: "sid_1" };
    expect(stepUpSatisfied({ userId: "u1", session, hasPassword: false }, now)).toBe(false);
    expect(stepUpSatisfied({ userId: "u1", session: { ...session, reauthAt: minutesAgo(2) }, hasPassword: false }, now)).toBe(true);
    expect(stepUpSatisfied({ userId: "u1", session: { ...session, reauthAt: minutesAgo(11) }, hasPassword: false }, now)).toBe(false);
  });

  it("asks a password account to confirm, as before", () => {
    expect(stepUpSatisfied({ userId: "u1", session: { id: "s1", reauthAt: null }, hasPassword: true }, now)).toBe(false);
    expect(stepUpSatisfied({ userId: "u1", session: { id: "s1", reauthAt: minutesAgo(1) }, hasPassword: true }, now)).toBe(true);
  });

  it("without Codefox, does not ask an account with no password for one it cannot give", () => {
    codefox.on = false;
    expect(stepUpSatisfied({ userId: "u1", session: { id: "s1", reauthAt: null }, hasPassword: false }, now)).toBe(true);
    expect(stepUpSatisfied({ userId: "u1", session: { id: "s1", reauthAt: null }, hasPassword: true }, now)).toBe(false);
  });
});

describe("reauthMethod", () => {
  it("confirms through Codefox for a person with no password, and by password otherwise", () => {
    expect(reauthMethod({ passwordHash: null })).toBe("codefox");
    expect(reauthMethod({ passwordHash: "argon2id$x" })).toBe("password");
    codefox.on = false;
    expect(reauthMethod({ passwordHash: null })).toBe("password");
  });
});
