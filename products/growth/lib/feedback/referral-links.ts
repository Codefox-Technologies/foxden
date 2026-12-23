import { and, eq } from "drizzle-orm";
import { suppressAddresses } from "@/lib/audience/suppressions";
import { isEmail, normalizeEmail } from "@/lib/audience/email";
import type { Db, DbOrTx } from "@/lib/db/client";
import { forms, referralInvites, referralPrograms } from "@/lib/db/schema";
import { readReferralInviteToken, readReferralToken, referralUrl, type ReferralParts } from "./tokens";

/**
 * The links people already hold keep working. No programme is made, no invitation goes out and nothing is counted any
 * more.
 */

async function formKeyOf(dbx: DbOrTx, parts: ReferralParts): Promise<string | null> {
  const [row] = await dbx.select({ key: forms.publicKey }).from(referralPrograms).innerJoin(forms, eq(forms.id, referralPrograms.formId)).where(eq(referralPrograms.id, parts.programId)).limit(1);
  return row?.key ?? null;
}

/** Null for a link this server did not sign. */
export async function whereReferralGoes(dbx: DbOrTx, token: string): Promise<string | null> {
  const parts = readReferralToken(token);
  const key = parts ? await formKeyOf(dbx, parts) : null;
  return key ? `/s/${key}` : null;
}

/** The link a referrer's own page (`/i/<token>`) shows them to share, or null for a page this server did not sign. */
export async function linkToShare(dbx: DbOrTx, token: string): Promise<string | null> {
  const parts = readReferralInviteToken(token);
  return parts && (await formKeyOf(dbx, parts)) ? referralUrl(parts) : null;
}

/** Kept as their own no (an unsubscribe). */
export async function stopInvites(db: Db, email: string): Promise<void> {
  if (!isEmail(email)) return;
  await suppressAddresses(db, [{ normalizedEmail: normalizeEmail(email), reason: "unsubscribed", source: "contact", note: "Stop link in a referral invitation" }]);
}

/** It is never sent, and the friend's address is not kept. */
export async function dropInvite(db: Db, inviteId: string): Promise<void> {
  await db.update(referralInvites).set({ state: "skipped", email: null }).where(and(eq(referralInvites.id, inviteId), eq(referralInvites.state, "queued")));
}
