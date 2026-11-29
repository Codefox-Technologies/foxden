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
 * How a Partner Portal account comes into existence (PRD P-1).
 *
 * There is no self-signup, ever. An admin presses "Invite to portal" on the
 * partner detail page, which mints a single-use token; the partner sets a
 * password on first use and the token is burned. The same mechanism serves
 * "forgot password" — one flow, one column pair, one expiry rule.
 *
 * Only the token's hash is stored, under its own key domain, so a database dump
 * yields nothing that can be redeemed and a portal invite can never be
 * interchanged with anything that grants CRM access.
 *
 * See `./auth.ts` for why this module registers no MCP tools.
 */

/** An invite is a credential in the post. It should not outlive the week. */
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
 * Issue (or re-issue) a portal invite for a partner.
 *
 * Re-inviting an existing account replaces its token, which invalidates the
 * previous one — a resent invite must not leave two live credentials in two
 * inboxes. It deliberately does NOT clear an existing password: re-inviting
 * someone who already signed in is a mistake we should not turn into a lockout.
 *
 * A `pending` partner may be invited — the agreement often lands after the
 * introductions do, and the sign-in gates will hold them out until the
 * partnership is active. A non-referral partner may not: they would be signing
 * in to a room that can never contain anything.
 *
 * **Admins only** — Bastian's answer to the open question. Issuing a portal
 * invite hands an external party keys to a slice of the CRM, so it sits with
 * the same people who already control the sensitive settings rather than with
 * whichever rep happens to own the partner. Enforced here rather than only on
 * the button, so a script or a future caller inherits the rule instead of
 * having to remember it.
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
  // Only a kind that earns has a portal (the kind's role, migration 0175).
  if (!(await kindEarns(tx, partner.kind))) return { ok: false, refusal: "not_a_referral_partner" };
  // Sign-in admits only an active partnership (`partnerIsAdmissible`), so an invite to a pending or ended one mailed a
  // link that set a password and then let nobody in (soft-launch test).
  if (partner.status !== "active") return { ok: false, refusal: "partner_not_active" };

  const token = generateToken();
  const expiresAt = new Date(Date.now() + INVITE_TTL_MS);
  const fields = {
    inviteTokenHash: hashToken(token, "partner-invite"),
    inviteExpiresAt: expiresAt,
    updatedAt: new Date(),
  };

  // Matched on lower(email) — the expression the uniqueness index is built on —
  // so an existing account is found whatever case its address was stored in.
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
    // An address already spoken for by a DIFFERENT partner cannot be re-pointed:
    // an account maps to exactly one partner record, and silently moving it
    // would hand one partner's history to another.
    if (existing.partnerId !== input.partnerId) return { ok: false, refusal: "email_taken" };
    // Disabling is a deliberate revocation — someone left the partner firm, or
    // their account was compromised. Pressing "Invite" must not quietly undo it
    // and post a working credential to an address we cut off on purpose.
    // Re-enabling is its own decision, taken explicitly, and only then can an
    // invite be issued. (Redemption is gated on the same flag, so allowing the
    // invite here would also contradict that guard.)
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
 * Redeem an invite (or a password reset) and set the password.
 *
 * Single-use is enforced by the database, not by a read-then-write: the token
 * hash and its expiry are part of the UPDATE's own WHERE, so two simultaneous
 * redemptions cannot both succeed and a second use finds nothing to claim.
 *
 * Setting the password revokes every existing session for the account (P-9) —
 * if the reset was a recovery from someone else holding the password, leaving
 * their session alive would defeat the point.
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

  // Hash before the claim, so a slow argon2 cannot widen the window in which a
  // stolen token is still live.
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

  // Unknown, expired, already used, or disabled — all one answer, so a stranger
  // holding a burnt token learns nothing about which it was.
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
 * Begin a password reset. Returns the token to mail, or null when the address
 * has no account.
 *
 * The caller must answer identically either way: the whole point is that a
 * stranger cannot use this form to discover which addresses are partners. That
 * is why this returns null rather than a refusal — there is nothing for a
 * caller to accidentally render.
 *
 * Deliberately not gated on partner status or kind: a partner whose agreement
 * lapsed can still hold a valid account, and refusing here would be an
 * enumeration signal. The sign-in gates decide who actually gets in.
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
 * Invite someone at a partner to the partner portal and mail them the single-use link (the partner page's Invite
 * form and `invite_partner_to_portal`). `link` is shown once so the person who invited can pass it on by hand;
 * `emailed` is false when mail is off or the provider refused, never implying it was sent.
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
