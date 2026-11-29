/**
 * First boot through a sign-in door: an install's first admin is whoever signs
 * in — through a door that proves the address (Codefox Admin, Google) — as the
 * address the operator named in `SEED_OWNER_EMAIL` (`env/index.ts`'s
 * `firstOwnerShape`). Fennec's rule since FNC-95, and Cape's,
 * Corsac's and Pampas' too ("I never even wanted a separate password").
 *
 * **Why this is shared.** Without it, Corsac and Pampas made whoever signed in
 * first a `member`, which closed `/setup` (their "set up" is "any user") and
 * left the install with no admin at all; Cape refused every sign-in until a
 * password `/setup` had run. The one rule here:
 *
 *  - the owner's sign-in, before the install is set up, makes the first admin
 *    (`first_admin`), serialized on a transaction-scoped advisory lock so two
 *    first sign-ins at once make one admin (`first-admin.ts` says why the lock
 *    has to come before the check);
 *  - anybody else's, before then, must not end first boot (`not_owner`). A
 *    product whose "set up" a member account would satisfy refuses it with
 *    `SETUP_REQUIRED`; Fennec, whose "set up" is an active admin, admits it as
 *    it always has, because a member there closes nothing;
 *  - once the install is set up nothing here changes anything (`ordinary`): the
 *    product's own rule decides, exactly as before.
 *
 * **The table stays in the product** (`AGENTS.md`: ports, never tables). What
 * "set up" means and how the owner's row is made arrive as callbacks: `isSetUp`
 * is "any user" where `/setup` closes on the first row and "an active admin" in
 * Fennec; `claim` is a plain insert, plus Cape's first tenant, or Fennec's
 * create-or-promote. The password `/setup` (`insertFirstAdmin`) takes the same
 * lock key by default, so a password first boot and a sign-in first boot cannot
 * both win either.
 */

import { sql } from "drizzle-orm";
import type { ProvisionRefusal } from "./codefox-callback.ts";
import { FIRST_ADMIN_LOCK_KEY, type AnyDb, type AnyTx } from "./first-admin.ts";
import type { SignInMethods } from "./sign-in-methods.ts";

/**
 * Whether a verified address is the owner's. Both sides are trimmed and
 * lower-cased; no owner named means nobody is.
 */
export function isFirstOwner(email: string, ownerEmail: string | undefined): boolean {
  const owner = ownerEmail?.trim().toLowerCase();
  return Boolean(owner) && email.trim().toLowerCase() === owner;
}

export type FirstSignIn<U> =
  /** Past first boot: the product's own provisioning decides, unchanged. */
  | { kind: "ordinary" }
  /** The owner, before first boot: `claim` ran under the lock, and this is what it returned. */
  | { kind: "first_admin"; user: U }
  /** Somebody else, before first boot. They must not end it. */
  | { kind: "not_owner" };

export interface FirstSignInInput<U> {
  /** The verified address the door returned. */
  email: string;
  /** `env().SEED_OWNER_EMAIL`. Unset, nobody is the owner and first boot waits. */
  ownerEmail: string | undefined;
  /**
   * The product's "past first boot", read on the connection it is handed (the
   * locked transaction, for the owner). Method syntax so a product's narrower
   * `(db: DbOrTx) => …` is assignable.
   */
  isSetUp(q: unknown): Promise<boolean>;
  /** Make the owner the admin, inside the locked transaction. */
  claim(tx: unknown): Promise<U>;
  /** Defaults to `FIRST_ADMIN_LOCK_KEY`, the one `insertFirstAdmin` takes. */
  lockKey?: number;
}

/**
 * Decides a sign-in against first boot. Call it before the product's ordinary
 * find-or-create, with the address the door verified.
 *
 * Only the owner takes the lock: nobody else can end first boot, so a stale
 * "not set up" read can only refuse somebody a moment early, never admit them.
 */
export async function firstSignIn<U>(db: AnyDb, input: FirstSignInInput<U>): Promise<FirstSignIn<U>> {
  if (!isFirstOwner(input.email, input.ownerEmail)) {
    return (await input.isSetUp(db)) ? { kind: "ordinary" } : { kind: "not_owner" };
  }
  const lockKey = input.lockKey ?? FIRST_ADMIN_LOCK_KEY;
  return db.transaction(async (tx: AnyTx) => {
    // Before the check, not after: the loser blocks here and then sees the winner's admin.
    await tx.execute(sql`select pg_advisory_xact_lock(${lockKey})`);
    if (await input.isSetUp(tx)) return { kind: "ordinary" } as const;
    return { kind: "first_admin", user: await input.claim(tx) } as const;
  });
}

/**
 * What a product's provisioning returns for `not_owner`, and what its sign-in
 * legs refuse with (`?error=setup_required`). `completeCodefoxSignIn` reads it
 * as a refusal with this reason rather than as a switched-off account.
 */
export type SetupRequired = ProvisionRefusal<"setup_required">;
export const SETUP_REQUIRED: SetupRequired = Object.freeze({ refuse: "setup_required" });

/**
 * How `/setup` makes this install's first admin, from the doors it draws and the
 * owner it names:
 *
 *  - `sign_in`: a door that proves the address, and an owner. No password is
 *    asked for; `/setup` says "sign in with Codefox (or Google, or Microsoft) as <owner>".
 *  - `no_owner`: such a door, but nobody named. Nobody can be the first admin
 *    until the operator sets `SEED_OWNER_EMAIL`, and `/setup` says so.
 *  - `password`: no such door at all (no Codefox issuer, no Google or Microsoft
 *    client), so the password is the only way in and `/setup`'s form makes the
 *    admin: the one case a first boot still asks for a password.
 *
 * The door is Codefox where configured, else Google, else Microsoft (`entra`).
 */
export type FirstBootProvider = "codefox" | "google" | "entra";

export type FirstBootDoor =
  | { by: "sign_in"; door: FirstBootProvider; owner: string }
  | { by: "no_owner"; door: FirstBootProvider }
  | { by: "password" };

export function firstBootDoor(doors: SignInMethods, ownerEmail: string | undefined): FirstBootDoor {
  const door = doors.codefox ? "codefox" : doors.google ? "google" : doors.entra ? "entra" : null;
  if (!door) return { by: "password" };
  const owner = ownerEmail?.trim().toLowerCase();
  return owner ? { by: "sign_in", door, owner } : { by: "no_owner", door };
}
