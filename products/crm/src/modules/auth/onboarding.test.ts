import { beforeEach, describe, expect, it, vi } from "vitest";
import { sha256Hex } from "@codefox/shared/crypto/purpose-keys.ts";
import {
  SETUP_LINK_TTL_MS,
  hashSetupToken,
  issueSetupLink,
  setupLinkLines,
  setupLinkRefusal,
} from "../../../scripts/setup-link.mjs";

/**
 * The password onboarding's rules that need no database (FNC-508): when the
 * one-shot issues a setup link and what it stores, and when the app refuses a
 * setup or invitation link before it reads anything. The links' whole life
 * against Postgres is tests/integration/password-onboarding.test.ts.
 */

const box = vi.hoisted(() => ({ codefox: false, google: false, entra: false, fromAdmin: false }));
vi.mock("@/config/env", () => ({
  env: () => ({ APP_ORIGIN: "https://crm.test", NODE_ENV: "production", SEED_OWNER_EMAIL: "owner@acme.test" }),
  features: {
    codefoxSso: () => box.codefox,
    googleSso: () => box.google,
    entraSso: () => box.entra,
    peopleFromAdmin: () => box.fromAdmin,
  },
}));

/** A database that fails the test the moment anything reads or writes it. */
const untouchable = new Proxy({}, {
  get: (_t, key) => {
    throw new Error(`the database was touched (${String(key)})`);
  },
}) as never;

const TOKEN = "a".repeat(43);
const LONG = "correct horse battery staple";

describe("the setup link the one-shot issues", () => {
  const owner = { SEED_OWNER_EMAIL: " Owner@Acme.test " };

  it("is issued only on a password-only instance that names its owner and manages its own people", () => {
    expect(setupLinkRefusal(owner)).toBeNull();
    expect(setupLinkRefusal({ ...owner, PEOPLE_MANAGED_BY: "fennec" })).toBeNull();
    for (const door of [{ CODEFOX_AUTH_ISSUER: "https://admin.test" }, { GOOGLE_CLIENT_ID: "x" }, { ENTRA_CLIENT_ID: "x" }]) {
      expect(setupLinkRefusal({ ...owner, ...door })).toContain("sign-in provider");
    }
    expect(setupLinkRefusal({ ...owner, PEOPLE_MANAGED_BY: "admin" })).toContain("Codefox Admin");
    expect(setupLinkRefusal({})).toContain("SEED_OWNER_EMAIL");
    expect(setupLinkRefusal({ SEED_OWNER_EMAIL: "owner@" })).toContain("SEED_OWNER_EMAIL");
  });

  it("stores the hash the app looks up, never the token", () => {
    expect(hashSetupToken(TOKEN)).toBe(sha256Hex(TOKEN));
    expect(hashSetupToken(TOKEN)).not.toContain(TOKEN);
  });

  /** A postgres.js stand-in: answers the admin and address checks, records every statement. */
  function fakeSql(answers: { admin?: boolean; taken?: boolean } = {}) {
    const statements: { text: string; values: unknown[] }[] = [];
    const tx = async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const text = strings.join("?");
      statements.push({ text, values });
      if (text.includes("role = 'admin'")) return answers.admin ? [{ "?column?": 1 }] : [];
      if (text.includes("WHERE email")) return answers.taken ? [{ "?column?": 1 }] : [];
      return [];
    };
    return { sql: { begin: (fn: (t: typeof tx) => unknown) => fn(tx) } as never, statements };
  }

  it("voids every earlier link and stores a fresh one for 24 hours, under the membership lock", async () => {
    const { sql, statements } = fakeSql();
    const issued = await issueSetupLink(sql, { ...owner, APP_ORIGIN: "https://crm.acme.test/" });
    if (!("link" in issued)) throw new Error("no link");
    const token = issued.link.replace("https://crm.acme.test/setup/", "");
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(issued.owner).toBe("owner@acme.test");
    expect(statements[0]!.text).toContain("pg_advisory_xact_lock(601774318)");
    const del = statements.findIndex((s) => s.text.includes("DELETE FROM setup_tokens"));
    const ins = statements.findIndex((s) => s.text.includes("INSERT INTO setup_tokens"));
    expect(del).toBeGreaterThan(0);
    expect(ins).toBeGreaterThan(del);
    const [hash, expiresAt] = statements[ins]!.values as [string, Date];
    expect(hash).toBe(sha256Hex(token));
    expect(expiresAt.getTime() - Date.now()).toBeGreaterThan(SETUP_LINK_TTL_MS - 5_000);
    expect(JSON.stringify(statements)).not.toContain(token);
    expect(setupLinkLines(issued)).toEqual([
      "First owner: open this link to make owner@acme.test this instance's admin with a password (it works once, for 24 hours):",
      `  ${issued.link}`,
    ]);
    // Two runs, two different links.
    const again = await issueSetupLink(fakeSql().sql, owner);
    expect("link" in again && again.link).not.toBe(issued.link);
  });

  it("issues nothing once a manager exists, or when an account holds the owner's address", async () => {
    for (const answers of [{ admin: true }, { taken: true }]) {
      const { sql, statements } = fakeSql(answers);
      expect(await issueSetupLink(sql, owner)).toEqual({ refusal: expect.any(String) });
      expect(statements.some((s) => /DELETE|INSERT/.test(s.text))).toBe(false);
    }
  });
});

describe("the app's side of the links", () => {
  beforeEach(() => Object.assign(box, { codefox: false, google: false, entra: false, fromAdmin: false }));

  it("counts the password as the door only with no provider drawn and Fennec managing its people", async () => {
    const { passwordIsTheDoor } = await import("./onboarding");
    expect(passwordIsTheDoor()).toBe(true);
    for (const door of ["codefox", "google", "entra", "fromAdmin"] as const) {
      Object.assign(box, { codefox: false, google: false, entra: false, fromAdmin: false, [door]: true });
      expect(passwordIsTheDoor(), door).toBe(false);
    }
  });

  it("refuses both links on an instance with a provider, or in admin mode, before reading anything", async () => {
    const { acceptInviteWithPassword, completeSetup, inviteLinkEmail, setupLinkOwner } = await import("./onboarding");
    for (const door of ["codefox", "google", "entra", "fromAdmin"] as const) {
      Object.assign(box, { codefox: false, google: false, entra: false, fromAdmin: false, [door]: true });
      expect(await setupLinkOwner(untouchable, TOKEN)).toBeNull();
      expect(await inviteLinkEmail(untouchable, TOKEN)).toBeNull();
      expect(await completeSetup(untouchable, TOKEN, { name: "Ada", password: LONG })).toEqual({ ok: false });
      expect(await acceptInviteWithPassword(untouchable, TOKEN, { name: "Ada", password: LONG })).toEqual({ ok: false });
    }
  });

  it("refuses a token that is not one, a blank name, and a password the policy does not take", async () => {
    const { acceptInviteWithPassword, completeSetup, setupLinkOwner } = await import("./onboarding");
    for (const token of ["", "short", "../../etc/passwd", "a".repeat(129), `${"a".repeat(42)}!`]) {
      expect(await setupLinkOwner(untouchable, token)).toBeNull();
      expect(await completeSetup(untouchable, token, { name: "Ada", password: LONG })).toEqual({ ok: false });
      expect(await acceptInviteWithPassword(untouchable, token, { name: "Ada", password: LONG })).toEqual({ ok: false });
    }
    expect(await completeSetup(untouchable, TOKEN, { name: " \n ", password: LONG })).toEqual({ ok: false });
    await expect(completeSetup(untouchable, TOKEN, { name: "Ada", password: "short" })).rejects.toThrow("at least");
    await expect(acceptInviteWithPassword(untouchable, TOKEN, { name: "Ada", password: "p".repeat(257) })).rejects.toThrow("at most");
  });
});
