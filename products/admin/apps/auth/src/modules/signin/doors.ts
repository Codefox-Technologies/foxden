import { eq, sql } from "drizzle-orm";
import { emailSignInConfig, entraConfig, env, foxdenPortalConfig, googleOidcConfig } from "@/config/env";
import type { Db, DbOrTx } from "@/db/client";
import { orgs } from "@/db/schema";
import { writeAudit } from "@/modules/audit/service";

/**
 * The Owner's switch per provider, on the home organization's `settings`. Every place a provider is drawn or
 * started reads it, and the start and callback routes refuse one that is off, so a hand-made link cannot get
 * past a hidden button. Absence is on; only a stored `false` is off.
 */
export const SIGN_IN_CHOICES_KEY = "signInProviders";

export type SignInProvider = "google" | "entra";

interface SignInChoices {
  google: boolean;
  entra: boolean;
}

export interface SignInDoors {
  google: boolean;
  entra: boolean;
  email: boolean;
  /** Set by whoever hosts this Foxden, so, like the email link, no switch. */
  foxden: boolean;
}

interface SignInSetup {
  google: boolean;
  entra: boolean;
  email: boolean;
  foxden: boolean;
}

export class SignInChoiceRefused extends Error {}

/** Anything but an explicit `false` is on. */
export function readChoices(settings: Record<string, unknown> | null | undefined): SignInChoices {
  const stored = settings?.[SIGN_IN_CHOICES_KEY];
  const value = stored && typeof stored === "object" ? (stored as Record<string, unknown>) : {};
  return { google: value.google !== false, entra: value.entra !== false };
}

/** The email link has no switch: it is the way back in. */
export function doorsFrom(setup: SignInSetup, choices: SignInChoices): SignInDoors {
  return { google: setup.google && choices.google, entra: setup.entra && choices.entra, email: setup.email, foxden: setup.foxden };
}

/**
 * At least one set-up provider stays on, or the email link is set up. A provider that is not set up may always
 * be switched off.
 */
export function assertSomeoneCanSignIn(setup: SignInSetup, next: SignInChoices): void {
  const doors = doorsFrom(setup, next);
  if (doors.google || doors.entra || doors.email || doors.foxden) return;
  throw new SignInChoiceRefused(
    "That would leave no way to sign in. Keep Google or Microsoft on, or set up the email sender on Connections first.",
  );
}

export function signInSetup(): SignInSetup {
  return {
    google: googleOidcConfig() !== null,
    entra: entraConfig() !== null,
    email: emailSignInConfig() !== null,
    foxden: foxdenPortalConfig() !== null,
  };
}

export async function signInChoices(db: DbOrTx): Promise<SignInChoices> {
  const rows = await db.select({ settings: orgs.settings }).from(orgs).where(eq(orgs.id, env().HOME_ORG_ID)).limit(1);
  return readChoices(rows[0]?.settings);
}

export async function signInDoors(db: DbOrTx): Promise<SignInDoors> {
  return doorsFrom(signInSetup(), await signInChoices(db));
}

export async function providerOpen(db: DbOrTx, provider: SignInProvider): Promise<boolean> {
  return (await signInDoors(db))[provider];
}

export async function setSignInChoices(
  db: Db,
  input: { choices: SignInChoices; actorIdentityId: string | null },
): Promise<void> {
  assertSomeoneCanSignIn(signInSetup(), input.choices);
  const orgId = env().HOME_ORG_ID;
  await db.transaction(async (tx) => {
    const before = await signInChoices(tx);
    const value = { google: input.choices.google, entra: input.choices.entra };
    const updated = await tx
      .update(orgs)
      .set({ settings: sql`${orgs.settings} || ${JSON.stringify({ [SIGN_IN_CHOICES_KEY]: value })}::jsonb` })
      .where(eq(orgs.id, orgId))
      .returning({ id: orgs.id });
    if (updated.length === 0) throw new SignInChoiceRefused("The home organization is missing, so there is nothing to save.");
    if (before.google === value.google && before.entra === value.entra) return;
    await writeAudit(tx, {
      actorIdentityId: input.actorIdentityId,
      action: "org.sign_in_providers_changed",
      entityType: "org",
      entityId: orgId,
      before: { google: before.google, microsoft: before.entra },
      after: { google: value.google, microsoft: value.entra },
    });
  });
}
