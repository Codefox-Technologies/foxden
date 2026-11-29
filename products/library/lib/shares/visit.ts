/**
 * Opening a share link (design §8.4; `/r/_s/<token>`): what the person holding it is shown, step by step.
 *
 * 1. The link itself: unknown and revoked read the same ("does not work"); then expired, then withdrawn.
 * 2. Its password, when it has one, once per visit.
 * 3. Verification, when it asks for it: a code sent to the address it is bound to, or to the address
 *    the person gives for a link that asks anyone to verify. Once per visit.
 * 4. Only then the delivery boundary (lib/outsiders/deliver.ts), so nothing about what is shared, its
 *    title included, is said to someone who has not passed the steps.
 *
 * A visit (lib/outsiders/session.ts) remembers the passed steps, for this share only.
 */
import { verifyPassword } from "@codefox/shared/auth/password.ts";
import { and, eq } from "drizzle-orm";
import { email as mailConfig, shareSettings } from "@/lib/config/env";
import type { DbOrTx } from "@/lib/db/client";
import { users } from "@/lib/db/schema";
import { companyName } from "@/lib/settings/company";
import { deliverable, type Delivery, type NotDelivered } from "@/lib/outsiders/deliver";
import { attemptsInHour, overLimit, recordAttempt } from "@/lib/outsiders/ratelimit";
import { readVisit, type Visit } from "@/lib/outsiders/session";
import { pinOf, shareByToken, shareState, type ShareRow } from "./share";

export interface LinkContext {
  organisation: string;
}

export type LinkVisit =
  | { step: "gone" }
  | { step: "expired"; context: LinkContext }
  | { step: "withdrawn"; context: LinkContext }
  | { step: "password"; share: ShareRow; context: LinkContext }
  | { step: "verify"; share: ShareRow; context: LinkContext; bound: string | null; mail: boolean }
  | { step: "refused"; share: ShareRow; context: LinkContext; refusal: NotDelivered }
  | { step: "open"; share: ShareRow; context: LinkContext; visit: Visit | null; delivery: Extract<Delivery, { ok: true }>; sharer: string };

/** An address shown as a hint without spelling it out: `j•••@apex.co.za`. */
export const maskAddress = (address: string) => {
  const [local = "", domain = ""] = address.split("@");
  return `${local.slice(0, 1)}•••@${domain}`;
};

export async function visitLink(db: DbOrTx, token: string, cookie: string | undefined, now = new Date()): Promise<LinkVisit> {
  const share = await shareByToken(db, token);
  if (!share || share.kind === "member") return { step: "gone" };
  const state = shareState(share, now);
  // A link moved or replaced with its page reads as an unknown one; a link its sharer stopped says so.
  if (state === "revoked" && share.revokedWhy !== "revoked") return { step: "gone" };
  const context = { organisation: await companyName(db, share.organisationId) };
  if (state === "expired") return { step: "expired", context };
  if (state === "withdrawn" || state === "revoked") return { step: "withdrawn", context };
  const visit = await readVisit(db, share, cookie, now);
  if (share.passwordHash && !visit?.passwordOk) return { step: "password", share, context };
  const verified = visit?.email && (share.kind !== "email" || visit.email === share.email);
  if (share.verify && !verified) return { step: "verify", share, context, bound: share.kind === "email" ? maskAddress(share.email!) : null, mail: mailConfig() !== null };
  const delivery = await deliverable(db, { organisationId: share.organisationId, pageId: share.pageId }, pinOf(share));
  if (!delivery.ok) return { step: "refused", share, context, refusal: delivery };
  const [by] = await db.select({ name: users.name }).from(users).where(and(eq(users.organisationId, share.organisationId), eq(users.id, share.createdBy)));
  return { step: "open", share, context, visit, delivery, sharer: by?.name ?? context.organisation };
}

const TOO_MANY = "Too many wrong passwords. Try again in an hour.";

export type PasswordChecked = { ok: true } | { ok: false; message: string };

/**
 * A link's password, checked by the shared argon2id (`verifyPassword`), with at most
 * `LIBRARY_SHARE_PASSWORD_TRIES` wrong ones an hour per link, whoever sends them (ratelimit.ts).
 */
export async function checkLinkPassword(db: DbOrTx, share: ShareRow, password: string, now = new Date()): Promise<PasswordChecked> {
  if (!share.passwordHash || shareState(share, now) !== "live") return { ok: false, message: "This link no longer works." };
  const limit = shareSettings().passwordTriesHourly;
  if (await overLimit(db, "password", share.id, limit, now)) return { ok: false, message: TOO_MANY };
  if (await verifyPassword(share.passwordHash, password)) return { ok: true };
  await recordAttempt(db, "password", share.id, now);
  const left = limit - (await attemptsInHour(db, "password", share.id, now));
  if (left <= 0) return { ok: false, message: TOO_MANY };
  return { ok: false, message: left <= 3 ? `That password is not right. ${left === 1 ? "1 more try" : `${left} more tries`} before this link stops taking passwords for an hour.` : "That password is not right." };
}

/** Whether a visit has passed every step this share asks for (the link's files and images ask again). */
export async function passedSteps(db: DbOrTx, token: string, cookie: string | undefined, now = new Date()): Promise<{ share: ShareRow; visit: Visit | null } | null> {
  const v = await visitLink(db, token, cookie, now);
  return v.step === "open" ? { share: v.share, visit: v.visit } : null;
}
