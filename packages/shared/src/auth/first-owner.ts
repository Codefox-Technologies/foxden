/**
 * An install's first admin is whoever signs in, through a door that proves the address, as `SEED_OWNER_EMAIL`.
 * - The owner, before set-up, makes the first admin under an advisory lock, so two first sign-ins make one admin.
 * - Anybody else must not end first boot (`not_owner`): a `member` would close `/setup` and leave no admin. Refuse
 * them with `SETUP_REQUIRED` unless a member closes nothing in the product.
 * - `admitted` (Foxden Admin's signed assertion): the owner's account is made first by the same `claim`, and the
 * person is then `ordinary`.
 * - Once set up, the product's own rule decides.
 * The password `/setup` (`insertFirstAdmin`) takes the same lock key, so the two first boots cannot both win.
 */

import { sql } from "drizzle-orm";
import type { ProvisionRefusal } from "./codefox-callback.ts";
import { FIRST_ADMIN_LOCK_KEY, type AnyDb, type AnyTx } from "./first-admin.ts";
import type { SignInMethods } from "./sign-in-methods.ts";

/** Both sides are trimmed and lower-cased; with no owner named, nobody is. */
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
   * Read on the connection it is handed (the locked transaction, for the owner). Method syntax so a product's
   * narrower type is assignable.
   */
  isSetUp(q: unknown): Promise<boolean>;
  /**
   * Make the owner the admin, inside the locked transaction. When somebody `admitted` came first, `owner` is
   * `ownerEmail` with no name.
   */
  claim(tx: unknown, owner: { email: string; name: string | null }): Promise<U>;
  /** The name the door gave, handed to `claim`. */
  name?: string | null;
  /** The door is Foxden Admin's: its signed assertion says an Owner gave this person the product. Never set for Google or Microsoft. */
  admitted?: boolean;
  /** Defaults to `FIRST_ADMIN_LOCK_KEY`, the one `insertFirstAdmin` takes. */
  lockKey?: number;
}

/**
 * Call it before the product's find-or-create, with the verified address. Only the owner and somebody `admitted`
 * take the lock: a stale "not set up" read can refuse somebody a moment early, never admit them.
 */
export async function firstSignIn<U>(db: AnyDb, input: FirstSignInInput<U>): Promise<FirstSignIn<U>> {
  const isOwner = isFirstOwner(input.email, input.ownerEmail);
  if (!isOwner) {
    if (await input.isSetUp(db)) return { kind: "ordinary" };
    if (!input.admitted || !input.ownerEmail?.trim()) return { kind: "not_owner" };
  }
  const owner = isOwner ? { email: input.email, name: input.name ?? null } : { email: input.ownerEmail!.trim().toLowerCase(), name: null };
  const lockKey = input.lockKey ?? FIRST_ADMIN_LOCK_KEY;
  return db.transaction(async (tx: AnyTx) => {
    // Before the check, not after: the loser blocks here and then sees the winner's admin.
    await tx.execute(sql`select pg_advisory_xact_lock(${lockKey})`);
    if (await input.isSetUp(tx)) return { kind: "ordinary" } as const;
    const user = await input.claim(tx, owner);
    return isOwner ? ({ kind: "first_admin", user } as const) : ({ kind: "ordinary" } as const);
  });
}

/** What provisioning returns for `not_owner`; refused as `?error=setup_required`, not as a switched-off account. */
export type SetupRequired = ProvisionRefusal<"setup_required">;
export const SETUP_REQUIRED: SetupRequired = Object.freeze({ refuse: "setup_required" });

/**
 * How `/setup` makes the first admin:
 * - `sign_in`: a door that proves the address, and an owner. No password is asked for.
 * - `no_owner`: such a door, but nobody named. Nobody can be first until the operator sets `SEED_OWNER_EMAIL`.
 * - `password`: no such door, so `/setup`'s form makes the admin.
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

/**
 * Not where Foxden Admin signs people in and the owner is named: the first sign-in, whoever's it is, sets the
 * install up.
 */
export const setupComesFirst = (door: FirstBootDoor): boolean => door.by !== "sign_in" || door.door !== "codefox";

/**
 * The owner's name on their own first visit, or null. An account made while somebody else came first carries only
 * a `placeholder` (what stands before the `@`). A name anybody typed stays.
 */
export function ownerNameToTake(
  account: { name: string | null },
  identity: { email: string; name: string | null },
  ownerEmail: string | undefined,
  placeholder: string = identity.email.trim().split("@")[0]!,
): string | null {
  const given = identity.name?.trim();
  if (!given || !isFirstOwner(identity.email, ownerEmail)) return null;
  return account.name?.trim().toLowerCase() === placeholder.toLowerCase() && given !== account.name ? given : null;
}
