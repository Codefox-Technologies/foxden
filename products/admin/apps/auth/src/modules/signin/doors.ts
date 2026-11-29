import { eq, sql } from "drizzle-orm";
import { emailSignInConfig, entraConfig, env, googleOidcConfig } from "@/config/env";
import type { Db, DbOrTx } from "@/db/client";
import { orgs } from "@/db/schema";
import { writeAudit } from "@/modules/audit/service";

/**
 * Which identity providers the Owner shows on the sign-in page (product owner: Google and Microsoft
 * each show up when the Owner wants them, both set from Admin). One switch per provider, on the home organization's
 * `settings` under {@link SIGN_IN_CHOICES_KEY}, read by every place a provider is drawn or started: the sign-in and
 * invite pages, `/api/authorize`'s shortcut, the OAuth consent's switch link, and the start and callback routes,
 * which refuse a provider that is switched off so a hand-made link cannot get past a hidden button.
 *
 * Absence is on, so a box that set a client before this switch existed keeps its button; only a stored `false` is
 * off. A switch decides nothing about the keys: a provider shows only when it is both set up (Connections) and on.
 */
export const SIGN_IN_CHOICES_KEY = "signInProviders";

export type SignInProvider = "google" | "entra";

export interface SignInChoices {
  google: boolean;
  entra: boolean;
}

/** What each way in is: set up on the server, switched on by the Owner, and so shown. */
export interface SignInDoors {
  google: boolean;
  entra: boolean;
  email: boolean;
}

export interface SignInSetup {
  google: boolean;
  entra: boolean;
  email: boolean;
}

export class SignInChoiceRefused extends Error {}

/** The stored choices, read leniently: anything but an explicit `false` is on. */
export function readChoices(settings: Record<string, unknown> | null | undefined): SignInChoices {
  const stored = settings?.[SIGN_IN_CHOICES_KEY];
  const value = stored && typeof stored === "object" ? (stored as Record<string, unknown>) : {};
  return { google: value.google !== false, entra: value.entra !== false };
}

/** A provider is shown when it is set up and the Owner left it on. The email link has no switch: it is the way back in. */
export function doorsFrom(setup: SignInSetup, choices: SignInChoices): SignInDoors {
  return { google: setup.google && choices.google, entra: setup.entra && choices.entra, email: setup.email };
}

/**
 * Refuse a choice that would leave nobody able to sign in: at least one set-up provider stays on, or the email link
 * is set up. Switching off a provider that is not set up is always allowed; it shows nothing either way.
 */
export function assertSomeoneCanSignIn(setup: SignInSetup, next: SignInChoices): void {
  const doors = doorsFrom(setup, next);
  if (doors.google || doors.entra || doors.email) return;
  throw new SignInChoiceRefused(
    "That would leave no way to sign in. Keep Google or Microsoft on, or set up the email sender on Connections first.",
  );
}

export function signInSetup(): SignInSetup {
  return { google: googleOidcConfig() !== null, entra: entraConfig() !== null, email: emailSignInConfig() !== null };
}

export async function signInChoices(db: DbOrTx): Promise<SignInChoices> {
  const rows = await db.select({ settings: orgs.settings }).from(orgs).where(eq(orgs.id, env().HOME_ORG_ID)).limit(1);
  return readChoices(rows[0]?.settings);
}

/** The ways in this console offers right now. */
export async function signInDoors(db: DbOrTx): Promise<SignInDoors> {
  return doorsFrom(signInSetup(), await signInChoices(db));
}

/** Whether one provider may be started or completed right now (set up and on). */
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
      // In the words the Activity log prints: "Google: yes → no", "Microsoft: …".
      before: { google: before.google, microsoft: before.entra },
      after: { google: value.google, microsoft: value.entra },
    });
  });
}
