import { describe, expect, it, vi } from "vitest";
import { FIRST_ADMIN_LOCK_KEY } from "../src/auth/first-admin.ts";
import { SETUP_REQUIRED, firstBootDoor, firstSignIn, isFirstOwner } from "../src/auth/first-owner.ts";
import { signInMethods } from "../src/auth/sign-in-methods.ts";

/**
 * What this prevents, by name:
 *
 *  - **A stranger taking a fresh install.** Before first boot only the owner's
 *    address makes an admin; anybody else is `not_owner`, which a product with
 *    a `/setup` refuses.
 *  - **An install with no admin, ever.** Corsac and Pampas made the first
 *    sign-in a member, and that member closed `/setup`. `not_owner` never
 *    reaches `claim`, and never reaches the product's own find-or-create.
 *  - **Two first admins.** Two owner sign-ins at once both read "not set up"
 *    unless the second waits for the first: the lock is taken before the check,
 *    inside the same transaction as the claim.
 */

/** A database that records its statements in order; `setUp` answers the product's own check. */
function fakeDb() {
  const log: string[] = [];
  const tx = {
    execute: async (query: unknown) => {
      const q = query as { queryChunks?: unknown[] };
      log.push(`execute ${JSON.stringify(q.queryChunks ?? q)}`);
      return [];
    },
  };
  const db = {
    transaction: async <T>(fn: (t: typeof tx) => Promise<T>) => {
      log.push("begin");
      const out = await fn(tx);
      log.push("commit");
      return out;
    },
  };
  return { db, tx, log };
}

describe("isFirstOwner", () => {
  it("matches the owner's address whatever its case or padding, and nobody when none is named", () => {
    expect(isFirstOwner(" Owner@Example.org", "owner@example.org")).toBe(true);
    expect(isFirstOwner("owner@example.org", " OWNER@example.org ")).toBe(true);
    expect(isFirstOwner("someone@example.org", "owner@example.org")).toBe(false);
    expect(isFirstOwner("owner@example.org", undefined)).toBe(false);
    expect(isFirstOwner("", "")).toBe(false);
  });
});

describe("firstSignIn", () => {
  it("makes the owner the admin under the lock, before first boot", async () => {
    const { db, tx, log } = fakeDb();
    const isSetUp = vi.fn(async (q: unknown) => (log.push(`isSetUp ${q === tx ? "tx" : "db"}`), false));
    const claim = vi.fn(async (q: unknown) => (log.push(`claim ${q === tx ? "tx" : "db"}`), { id: "usr_owner" }));
    const result = await firstSignIn(db, { email: "Owner@Example.org", ownerEmail: "owner@example.org", isSetUp, claim });
    expect(result).toEqual({ kind: "first_admin", user: { id: "usr_owner" } });
    // The lock, then the check, then the claim — all on the one transaction.
    expect(log[0]).toBe("begin");
    expect(log[1]).toContain("pg_advisory_xact_lock");
    expect(log[1]).toContain(String(FIRST_ADMIN_LOCK_KEY));
    expect(log.slice(2)).toEqual(["isSetUp tx", "claim tx", "commit"]);
  });

  it("leaves the owner to the product's own rule once the install is set up", async () => {
    const { db } = fakeDb();
    const claim = vi.fn(async () => ({ id: "usr_owner" }));
    const result = await firstSignIn(db, {
      email: "owner@example.org", ownerEmail: "owner@example.org", isSetUp: async () => true, claim,
    });
    expect(result).toEqual({ kind: "ordinary" });
    // The loser of a race: it waited on the lock, saw the winner's admin, and made nothing.
    expect(claim).not.toHaveBeenCalled();
  });

  it("never lets anybody else end first boot", async () => {
    const { db, log } = fakeDb();
    const claim = vi.fn(async () => ({ id: "usr_x" }));
    const result = await firstSignIn(db, {
      email: "someone@example.org", ownerEmail: "owner@example.org", isSetUp: async () => false, claim,
    });
    expect(result).toEqual({ kind: "not_owner" });
    expect(claim).not.toHaveBeenCalled();
    // Nobody else can end first boot, so nobody else waits on its lock.
    expect(log).toEqual([]);
  });

  it("names nobody the owner while SEED_OWNER_EMAIL is unset — first boot waits", async () => {
    const { db } = fakeDb();
    const claim = vi.fn(async () => ({ id: "usr_x" }));
    expect(await firstSignIn(db, { email: "owner@example.org", ownerEmail: undefined, isSetUp: async () => false, claim }))
      .toEqual({ kind: "not_owner" });
    expect(claim).not.toHaveBeenCalled();
  });

  it("is ordinary for everybody once the install is set up", async () => {
    const { db } = fakeDb();
    expect(await firstSignIn(db, {
      email: "someone@example.org", ownerEmail: "owner@example.org", isSetUp: async () => true, claim: async () => null,
    })).toEqual({ kind: "ordinary" });
  });

  it("takes the product's own lock key when given one (Fennec's membership lock)", async () => {
    const { db, log } = fakeDb();
    await firstSignIn(db, {
      email: "owner@example.org", ownerEmail: "owner@example.org", isSetUp: async () => false, claim: async () => null, lockKey: 42,
    });
    expect(log[1]).toContain("42");
    expect(log[1]).not.toContain(String(FIRST_ADMIN_LOCK_KEY));
  });

  it("refuses with one reason, which the Codefox leg reads as a refusal and not a switched-off account", () => {
    expect(SETUP_REQUIRED).toEqual({ refuse: "setup_required" });
    expect(Object.isFrozen(SETUP_REQUIRED)).toBe(true);
  });
});

describe("firstBootDoor", () => {
  const codefox = signInMethods({ codefox: true, google: true, password: true });
  const google = signInMethods({ codefox: false, google: true, password: true });
  const entra = signInMethods({ codefox: false, google: false, entra: true, password: true });
  const password = signInMethods({ codefox: false, google: false, password: true });

  it("asks for no password where a door proves the address and an owner is named", () => {
    expect(firstBootDoor(codefox, " Owner@Example.org")).toEqual({ by: "sign_in", door: "codefox", owner: "owner@example.org" });
    expect(firstBootDoor(google, "owner@example.org")).toEqual({ by: "sign_in", door: "google", owner: "owner@example.org" });
    expect(firstBootDoor(entra, "owner@example.org")).toEqual({ by: "sign_in", door: "entra", owner: "owner@example.org" });
  });

  it("prefers Codefox, then Google, then Microsoft", () => {
    expect(firstBootDoor(signInMethods({ codefox: true, google: true, entra: true }), undefined)).toMatchObject({ door: "codefox" });
    expect(firstBootDoor(signInMethods({ codefox: false, google: true, entra: true }), undefined)).toMatchObject({ door: "google" });
  });

  it("says nobody is named rather than falling back to a password, where such a door exists", () => {
    expect(firstBootDoor(codefox, undefined)).toEqual({ by: "no_owner", door: "codefox" });
    expect(firstBootDoor(google, "  ")).toEqual({ by: "no_owner", door: "google" });
    expect(firstBootDoor(entra, undefined)).toEqual({ by: "no_owner", door: "entra" });
  });

  it("keeps the password first boot only where the password is the only door", () => {
    expect(firstBootDoor(password, "owner@example.org")).toEqual({ by: "password" });
    expect(firstBootDoor(password, undefined)).toEqual({ by: "password" });
  });
});
