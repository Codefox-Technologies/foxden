import { and, eq, gt, isNull, sql } from "drizzle-orm";
import type { Role } from "@codefox/shared/access";
import { generateToken, hashToken } from "@/common/crypto";
import { newId } from "@/common/ids";
import type { DbOrTx } from "@/db/client";
import { partners, partnerUsers } from "@/db/schema";
import { hashPassword } from "@codefox/shared/auth/password.ts";
import { LINK_TTL_MS } from "@codefox/shared/auth/link-token";
import { writeAudit } from "@/modules/activities/service";
import { MIN_PORTAL_PASSWORD_LENGTH, revokePartnerSessions } from "./auth";
import { kindEarns } from "@/modules/settings/option-lists";
import { features } from "@/config/env";
import type { Db } from "@/db/client";
import { getPartnerDetail } from "@/modules/partners/repository";
import { portalSetPasswordLink, sendPortalMail } from "./mail";

/**
 * There is no self-signup: an admin invites, and the single-use token sets a password. "Forgot password"
 * uses the same columns and expiry. Only the token's hash is stored, under its own key domain, so an
 * invite can never be interchanged with anything that grants CRM access. No MCP tool for this module; see
 * `./auth.ts`.
 */

const INVITE_TTL_MS = LINK_TTL_MS.fennecPortalInvite;

export type InviteRefusal =
  | "forbidden"
  | "partner_not_found"
  | "not_a_referral_partner"
  | "partner_not_active"
  | "email_taken"
  | "account_disabled"
  | "password_too_short"
  | "invalid_token";

interface PortalInvite {
  partnerUserId: string;
  /** The raw token. Returned once, for the mail. Never stored, never logged. */
  token: string;
  email: string;
  name: string;
  expiresAt: Date;
}

/**
 * Admins only, enforced here and not only on the button. Re-inviting replaces the token, so two live
 * credentials never sit in two inboxes, and does not clear an existing password, or it would be a lockout.
 * The partner must be active and of a kind that earns.
 */
export async function invitePartnerToPortal(
  tx: DbOrTx,
  input: {
    partnerId: string;
    email: string;
    name: string;
    actorUserId: string;
    actorRole: Role;
  },
): Promise<{ ok: true; invite: PortalInvite } | { ok: false; refusal: InviteRefusal }> {
  if (input.actorRole !== "admin") return { ok: false, refusal: "forbidden" };
  const email = input.email.trim().toLowerCase();
  const name = input.name.trim();

  const partner = (
    await tx
      .select({ id: partners.id, kind: partners.kind, status: partners.status })
      .from(partners)
      .where(eq(partners.id, input.partnerId))
      .limit(1)
  )[0];
  if (!partner) return { ok: false, refusal: "partner_not_found" };
  // Only a kind that earns has a portal.
  if (!(await kindEarns(tx, partner.kind))) return { ok: false, refusal: "not_a_referral_partner" };
  // Sign-in admits only an active partnership (`partnerIsAdmissible`), so an invite to any other would set a
  // password and then let nobody in.
  if (partner.status !== "active") return { ok: false, refusal: "partner_not_active" };

  const token = generateToken();
  const expiresAt = new Date(Date.now() + INVITE_TTL_MS);
  const fields = {
    inviteTokenHash: hashToken(token, "partner-invite"),
    inviteExpiresAt: expiresAt,
    updatedAt: new Date(),
  };

  // Matched on lower(email), the expression the uniqueness index is built on.
  const existing = (
    await tx
      .select({
        id: partnerUsers.id,
        partnerId: partnerUsers.partnerId,
        disabledAt: partnerUsers.disabledAt,
      })
      .from(partnerUsers)
      .where(eq(sql`lower(${partnerUsers.email})`, email))
      .limit(1)
  )[0];

  let partnerUserId: string;
  if (existing) {
    // An account maps to exactly one partner: moving it would hand one partner's history to another.
    if (existing.partnerId !== input.partnerId) return { ok: false, refusal: "email_taken" };
    // Disabling is a deliberate revocation, and "Invite" must not quietly undo it. Re-enabling is its own
    // decision; redemption is gated on the same flag.
    if (existing.disabledAt) return { ok: false, refusal: "account_disabled" };
    partnerUserId = existing.id;
    await tx
      .update(partnerUsers)
      .set({ ...fields, name })
      .where(eq(partnerUsers.id, existing.id));
  } else {
    partnerUserId = newId("pu");
    await tx.insert(partnerUsers).values({
      id: partnerUserId,
      partnerId: input.partnerId,
      email,
      name,
      ...fields,
    });
  }

  await writeAudit(tx, {
    actorUserId: input.actorUserId,
    action: "portal.invite_issued",
    entityType: "partner_user",
    entityId: partnerUserId,
    // The address and the expiry, never the token.
    after: { partnerId: input.partnerId, email, expiresAt: expiresAt.toISOString() },
  });

  return { ok: true, invite: { partnerUserId, token, email, name, expiresAt } };
}

/**
 * The token hash and its expiry are part of the UPDATE's own WHERE, so two simultaneous redemptions cannot
 * both succeed. Setting the password revokes every existing session, in case the reset was a recovery from
 * someone else holding it.
 */
export async function consumePortalInvite(
  tx: DbOrTx,
  token: string,
  password: string,
): Promise<{ ok: true; partnerUserId: string } | { ok: false; refusal: InviteRefusal }> {
  if (!token) return { ok: false, refusal: "invalid_token" };
  if (password.length < MIN_PORTAL_PASSWORD_LENGTH) {
    return { ok: false, refusal: "password_too_short" };
  }

  // Hash before the claim, so a slow argon2 cannot widen the window in which a stolen token is live.
  const passwordHash = await hashPassword(password);

  const claimed = (
    await tx
      .update(partnerUsers)
      .set({
        passwordHash,
        inviteTokenHash: null,
        inviteExpiresAt: null,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(partnerUsers.inviteTokenHash, hashToken(token, "partner-invite")),
          gt(partnerUsers.inviteExpiresAt, new Date()),
          // A disabled account's invite is inert; re-enabling is a staff action.
          isNull(partnerUsers.disabledAt),
        ),
      )
      .returning({ id: partnerUsers.id })
  )[0];

  // Unknown, expired, already used or disabled are one answer, so a stranger holding a burnt token learns
  // nothing.
  if (!claimed) return { ok: false, refusal: "invalid_token" };

  await revokePartnerSessions(tx, claimed.id);
  await writeAudit(tx, {
    actorPartnerUserId: claimed.id,
    action: "portal.password_set",
    entityType: "partner_user",
    entityId: claimed.id,
  });

  return { ok: true, partnerUserId: claimed.id };
}

/**
 * Returns the token to mail, or null when the address has no account. The caller must answer identically
 * either way, or a stranger can discover which addresses are partners. Not gated on partner status or kind
 * for the same reason: the sign-in gates decide who gets in.
 */
export async function requestPortalPasswordReset(
  tx: DbOrTx,
  email: string,
): Promise<PortalInvite | null> {
  const normalized = email.trim().toLowerCase();
  const token = generateToken();
  const expiresAt = new Date(Date.now() + INVITE_TTL_MS);

  const updated = (
    await tx
      .update(partnerUsers)
      .set({
        inviteTokenHash: hashToken(token, "partner-invite"),
        inviteExpiresAt: expiresAt,
        updatedAt: new Date(),
      })
      .where(
        and(eq(sql`lower(${partnerUsers.email})`, normalized), isNull(partnerUsers.disabledAt)),
      )
      .returning({
        id: partnerUsers.id,
        email: partnerUsers.email,
        name: partnerUsers.name,
      })
  )[0];
  if (!updated) return null;

  await writeAudit(tx, {
    actorPartnerUserId: updated.id,
    action: "portal.password_reset_requested",
    entityType: "partner_user",
    entityId: updated.id,
    after: { expiresAt: expiresAt.toISOString() },
  });

  return {
    partnerUserId: updated.id,
    token,
    email: updated.email,
    name: updated.name,
    expiresAt,
  };
}

/**
 * `link` is shown once so it can be passed on by hand; `emailed` is false when mail is off or the provider
 * refused.
 */
export async function invitePartnerAndMail(
  db: Db,
  input: { partnerId: string; email: string; name: string },
  actor: { userId: string; role: Role },
): Promise<{ ok: true; link: string; emailed: boolean; mailOff: boolean; email: string } | { ok: false; error: InviteRefusal | "partner_not_found" }> {
  const partner = await getPartnerDetail(db, input.partnerId);
  if (!partner) return { ok: false, error: "partner_not_found" };
  const issued = await db.transaction((tx) =>
    invitePartnerToPortal(tx, { partnerId: input.partnerId, email: input.email, name: input.name, actorUserId: actor.userId, actorRole: actor.role }),
  );
  if (!issued.ok) return { ok: false, error: issued.refusal };
  const link = portalSetPasswordLink(issued.invite.token);
  const emailed = await sendPortalMail(db, {
    brandId: partner.partner.brandId,
    to: issued.invite.email,
    name: issued.invite.name,
    partnerName: partner.partner.name,
    kind: "invite",
    link,
    expiresAt: issued.invite.expiresAt,
  });
  return { ok: true, link, emailed, mailOff: !features.email(), email: issued.invite.email };
}
