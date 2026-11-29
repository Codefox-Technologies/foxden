import type { Role } from "@codefox/shared/access";
import { beforeAll, describe, expect, it } from "vitest";
import type { DbOrTx } from "@/db/client";
import { authSessions, users } from "@/db/schema";
import { hashPassword, verifyPassword, verifyUserPassword } from "@codefox/shared/auth/password.ts";
import { loginWithPassword, setPassword } from "./service";

// Session tokens are hashed with a key derived from APP_SECRET; env parsing is
// lazy, so setting it here is enough (house convention, see crypto.test.ts).
beforeAll(() => {
  process.env.DATABASE_URL = "postgres://test:test@localhost:5432/test";
  process.env.APP_SECRET = "test-secret-0123456789abcdef0123456789abcdef";
});

/**
 * The password path, isolated from Postgres.
 *
 * `password_hash` is nullable (migration 0016) so a Google-only account —
 * everyone who signed in before this migration, and everyone who signs in
 * through PR #21's domain-allowlist flow from now on — can coexist with a
 * password account. The attack that opens up: an account with no hash is
 * presented with any password, argon2 throws on the empty digest, a `catch`
 * swallows it, and the caller reads "no error" as "authenticated". These
 * tests are what stops that.
 */

type UserRow = {
  id: string;
  email: string;
  name: string;
  role: Role;
  passwordHash: string | null;
  disabledAt: Date | null;
  kind?: "person" | "agent";
};

/**
 * The narrow slice of the Drizzle surface `loginWithPassword` touches: one
 * `select().from().where().limit()` read and one `insert().values()` write
 * (via `createSession`). Sessions minted are captured so a test can assert
 * none were, for the refused cases.
 */
function fakeDb(row: UserRow | null) {
  const inserted: unknown[] = [];
  const db = {
    select: () => ({
      from: () => ({
        where: () => ({
          limit: async () => (row ? [row] : []),
        }),
      }),
    }),
    insert: () => ({
      values: async (values: unknown) => {
        inserted.push(values);
      },
    }),
  } as unknown as DbOrTx;
  return { db, inserted };
}

const ssoOnlyAccount: UserRow = {
  id: "usr_sso",
  email: "sso@codefox.ai",
  name: "SSO Only",
  role: "member",
  passwordHash: null,
  disabledAt: null,
};

describe("password verification", () => {
  it("accepts the password it hashed and rejects a different one", async () => {
    const hash = await hashPassword("correct horse battery staple");
    expect(await verifyPassword(hash, "correct horse battery staple")).toBe(true);
    expect(await verifyPassword(hash, "correct horse battery stapl")).toBe(false);
  });

  it("refuses a NULL or empty stored hash rather than relying on argon2 to throw", async () => {
    expect(await verifyUserPassword(null, "anything")).toBe(false);
    expect(await verifyUserPassword("", "anything")).toBe(false);
    expect(await verifyUserPassword(null, "")).toBe(false);
    expect(await verifyPassword("", "anything")).toBe(false);
  });

  it("refuses a malformed stored hash", async () => {
    expect(await verifyPassword("not-a-hash", "anything")).toBe(false);
  });
});

describe("loginWithPassword", () => {
  it("ATTACK: any password against a NULL password_hash (SSO-only account) is refused, not authenticated", async () => {
    const candidates = [
      "",
      " ",
      "null",
      "hunter2",
      "$argon2id$v=19$m=19456,t=2,p=1$c29tZXNhbHQ$",
      "\0",
    ];
    for (const password of candidates) {
      const { db, inserted } = fakeDb(ssoOnlyAccount);
      const result = await loginWithPassword(db, ssoOnlyAccount.email, password);
      expect(result).toEqual({ ok: false, refusal: "no_password" });
      // Not merely a refusal: no session row may be minted either.
      expect(inserted).toEqual([]);
    }
  });

  it("mints a session for a matching password (control: the guard did not break the happy path)", async () => {
    const password = "an actual password";
    const { db, inserted } = fakeDb({
      ...ssoOnlyAccount,
      id: "usr_local",
      email: "local@codefox.ai",
      passwordHash: await hashPassword(password),
    });

    const result = await loginWithPassword(db, "local@codefox.ai", password);

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.user).toEqual({
        id: "usr_local",
        email: "local@codefox.ai",
        name: "SSO Only",
        role: "member",
      });
      expect(result.token).toBeTruthy();
    }
    expect(inserted).toHaveLength(1);
  });

  it("refuses the wrong password for an account that does have one", async () => {
    const { db, inserted } = fakeDb({
      ...ssoOnlyAccount,
      passwordHash: await hashPassword("the real password"),
    });
    expect(await loginWithPassword(db, ssoOnlyAccount.email, "not the real password")).toEqual({
      ok: false,
      refusal: "wrong_password",
    });
    expect(inserted).toEqual([]);
  });

  it("returns no_account for an unknown email, and mints no session", async () => {
    const { db, inserted } = fakeDb(null);
    expect(await loginWithPassword(db, "nobody@codefox.ai", "whatever")).toEqual({
      ok: false,
      refusal: "no_account",
    });
    expect(inserted).toEqual([]);
  });

  it("refuses a disabled account even with the correct password", async () => {
    const password = "an actual password";
    const { db, inserted } = fakeDb({
      ...ssoOnlyAccount,
      passwordHash: await hashPassword(password),
      disabledAt: new Date(),
    });
    expect(await loginWithPassword(db, ssoOnlyAccount.email, password)).toEqual({
      ok: false,
      refusal: "disabled",
    });
    expect(inserted).toEqual([]);
  });
});

describe("loginWithPassword, for an agent", () => {
  it("refuses the agent as an account that cannot sign in, even if a hash were somehow present", async () => {
    const password = "an actual password";
    for (const passwordHash of [null, await hashPassword(password)]) {
      const { db, inserted } = fakeDb({ ...ssoOnlyAccount, kind: "agent", passwordHash });
      expect(await loginWithPassword(db, ssoOnlyAccount.email, password)).toEqual({
        ok: false,
        refusal: "disabled",
      });
      expect(inserted).toEqual([]);
    }
  });
});

describe("setPassword", () => {
  it("refuses a password under the suite policy before writing anything", async () => {
    // Throws if touched: the policy check must come before the hash and write.
    const db = new Proxy({}, { get: () => { throw new Error("db touched"); } }) as DbOrTx;
    await expect(setPassword(db, "usr_local", "elevenchars")).rejects.toThrow(/at least 12/);
  });

  it("revokes the account's existing sessions alongside the new hash", async () => {
    // Whoever briefly held a session could otherwise plant a password and keep
    // the live cookie too — the revoke is the whole point of this test.
    const touched: string[] = [];
    const name = (t: unknown) => (t === users ? "users" : t === authSessions ? "authSessions" : "?");
    const db = {
      update: (t: unknown) => ({
        set: () => ({
          where: async () => {
            touched.push(`update:${name(t)}`);
          },
        }),
      }),
      delete: (t: unknown) => ({
        where: async () => {
          touched.push(`delete:${name(t)}`);
        },
      }),
      insert: () => ({
        values: async () => {
          touched.push("insert:audit");
        },
      }),
    } as unknown as DbOrTx;

    await setPassword(db, "usr_local", "a brand new password");

    expect(touched).toEqual(["update:users", "delete:authSessions", "insert:audit"]);
  });
});
