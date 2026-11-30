import { afterEach, describe, expect, it, vi } from "vitest";

// Same arrangement as playground.test.ts: the real schema, only the cached `env()` swapped.
const fakeEnv = vi.hoisted(() => ({ value: {} as Record<string, unknown> }));
vi.mock("@/lib/config/env", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/config/env")>();
  return { ...real, env: () => fakeEnv.value };
});

import { parseEnv } from "@/lib/config/env";
import {
  assertCanEmail,
  assertSendToSelf,
  GUEST_EMAIL_DOMAIN,
  GUEST_NO_EMAIL_REFUSAL,
  isGuestAddress,
  PlaygroundRefusalError,
  SEND_TO_SELF_REFUSAL,
} from "./playground";

const base = {
  DATABASE_URL: "postgres://x/y",
  APP_SECRET: "a".repeat(32),
  BASE_URL: "https://203.0.113.212:8442",
  ORG_NAME: "Foxden playground",
  EMAIL_BACKEND: "none",
  ALLOWED_EMAIL_DOMAINS: "codefox.ai",
};
const PLAYGROUND = {
  ...base,
  PLAYGROUND_MODE: "on",
  PLAYGROUND_RETENTION_DAYS: "14",
  PLAYGROUND_AI_DAILY_LIMIT: "20",
  CODEFOX_AUTH_ISSUER: "https://cloud.example.test/sso/playground",
  SEED_OWNER_EMAIL: "operator@codefox.ai",
};
const on = () => (fakeEnv.value = parseEnv(PLAYGROUND) as unknown as Record<string, unknown>);
const off = () => (fakeEnv.value = parseEnv(base) as unknown as Record<string, unknown>);
afterEach(() => off());

const guest = `guest-3f2b8c1e4d5a4b6c8d7e9f0a1b2c3d4e@${GUEST_EMAIL_DOMAIN}`;

describe("a playground guest has no mailbox", () => {
  it("is told by the placeholder domain Cloud files them under, and nothing else", () => {
    expect(isGuestAddress(guest)).toBe(true);
    expect(isGuestAddress(guest.toUpperCase())).toBe(true);
    expect(isGuestAddress("ada@gmail.com")).toBe(false);
    expect(isGuestAddress("x@evil.guest.playground.invalid.example.com")).toBe(false);
    expect(isGuestAddress(null)).toBe(false);
  });

  it("may add only their own placeholder as a recipient, so they can sign for themselves, and is told why otherwise", () => {
    on();
    expect(() => assertSendToSelf(guest, guest)).not.toThrow();
    expect(() => assertSendToSelf(guest, "friend@gmail.com")).toThrow(GUEST_NO_EMAIL_REFUSAL);
    expect(() => assertSendToSelf(guest, "friend@gmail.com")).toThrow(PlaygroundRefusalError);
    // A Google visitor keeps the ordinary send-to-self rule and wording.
    expect(() => assertSendToSelf("ada@gmail.com", "friend@gmail.com")).toThrow(SEND_TO_SELF_REFUSAL);
    expect(() => assertSendToSelf("ada@gmail.com", "ADA@gmail.com")).not.toThrow();
  });

  it("is refused a feature that needs a mailbox, in words, while everybody else is not", () => {
    expect(() => assertCanEmail(guest, "A one-time email code")).toThrow(/A one-time email code: Guests have no email address/);
    expect(() => assertCanEmail("ada@gmail.com", "A one-time email code")).not.toThrow();
    expect(() => assertCanEmail(null, "A one-time email code")).not.toThrow();
  });

  it("changes nothing off the playground", () => {
    off();
    expect(() => assertSendToSelf("ada@gmail.com", "anyone@example.com")).not.toThrow();
  });
});
