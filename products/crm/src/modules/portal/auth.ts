import { and, count, eq, gt, isNull, sql } from "drizzle-orm";
import { generateToken, hashToken } from "@/common/crypto";
import { newId } from "@/common/ids";
import { MIN_PORTAL_PASSWORD_LENGTH } from "./password-policy";
import type { DbOrTx } from "@/db/client";
import { auditEvents, partners, partnerSessions, partnerUsers } from "@/db/schema";
import { hashPassword, verifyUserPassword } from "@codefox/shared/auth/password.ts";
import { writeAudit } from "@/modules/activities/service";
import { notifyUsers } from "@/modules/notifications/service";
import { kindEarnsSql } from "@/modules/settings/option-lists";

/**
 * Partner sign-in resolves a different identity from different tables under a different key domain than
 * staff `auth/service.ts`, on purpose: neither can resolve the other's token, so a page that forgets a
 * check fails closed. Shorter life than staff's 30 days, since these are external accounts. Do not add MCP
 * tools for `modules/portal`: the tool surface is staff-only, and without a partner session a portal
 * function returns nothing or another partner's data.
 */
const PARTNER_SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days

export { MIN_PORTAL_PASSWORD_LENGTH } from "./password-policy";

export interface PortalSession {
  partnerUserId: string;
  partnerId: string;
  email: string;
  name: string;
  /** The partner firm, for the portal header; never a staff-facing field. */
  partnerName: string;
}

interface PortalSessionMeta {
  ip?: string | null;
  userAgent?: string | null;
}

/**
 * The three gates, one predicate for a session lookup and a sign-in alike, so revoking any one takes
 * effect on the next request: the person is not disabled, the partnership is `active`, and the partner's
 * kind earns. Deliberately not `decideAccess()`, which is the staff access feed.
 */
function partnerIsAdmissible() {
  return and(
    isNull(partnerUsers.disabledAt),
    eq(partners.status, "active"),
    kindEarnsSql(partners.kind),
  );
}

/** The raw token is returned once; only its keyed hash is stored. */
export async function createPartnerSession(
  db: DbOrTx,
  partnerUserId: string,
  meta: PortalSessionMeta = {},
): Promise<string> {
  const token = generateToken();
  await db.insert(partnerSessions).values({
    id: newId("pses"),
    partnerUserId,
    tokenHash: hashToken(token, "partner-session"),
    expiresAt: new Date(Date.now() + PARTNER_SESSION_TTL_MS),
    ip: meta.ip ?? null,
    userAgent: meta.userAgent?.slice(0, 400) ?? null,
  });
  return token;
}

/**
 * A staff `crm_session` token can never resolve here, nor the reverse: another key domain and another
 * table. A test asserts it, because it is the whole safety argument.
 */
export async function validatePartnerSession(
  db: DbOrTx,
  token: string,
): Promise<PortalSession | null> {
  if (!token) return null;
  const tokenHash = hashToken(token, "partner-session");
  const rows = await db
    .select({
      sessionId: partnerSessions.id,
      lastUsedAt: partnerSessions.lastUsedAt,
      partnerUserId: partnerUsers.id,
      partnerId: partnerUsers.partnerId,
      email: partnerUsers.email,
      name: partnerUsers.name,
      partnerName: partners.name,
    })
    .from(partnerSessions)
    .innerJoin(partnerUsers, eq(partnerUsers.id, partnerSessions.partnerUserId))
    .innerJoin(partners, eq(partners.id, partnerUsers.partnerId))
    .where(
      and(
        eq(partnerSessions.tokenHash, tokenHash),
        gt(partnerSessions.expiresAt, new Date()),
        partnerIsAdmissible(),
      ),
    )
    .limit(1);
  const row = rows[0];
  if (!row) return null;

  // At most once a minute, as for staff sessions.
  if (!row.lastUsedAt || Date.now() - row.lastUsedAt.getTime() > 60_000) {
    await db
      .update(partnerSessions)
      .set({ lastUsedAt: new Date() })
      .where(eq(partnerSessions.id, row.sessionId))
      .catch(() => {});
  }

  return {
    partnerUserId: row.partnerUserId,
    partnerId: row.partnerId,
    email: row.email,
    name: row.name,
    partnerName: row.partnerName,
  };
}

export async function partnerLogout(db: DbOrTx, token: string): Promise<void> {
  if (!token) return;
  await db
    .delete(partnerSessions)
    .where(eq(partnerSessions.tokenHash, hashToken(token, "partner-session")));
}

/**
 * Every session, with no exception for the current one: a partner rotating a leaked token must not keep
 * it. `changePartnerPassword` mints a replacement instead.
 */
export async function revokePartnerSessions(
  db: DbOrTx,
  partnerUserId: string,
): Promise<void> {
  await db.delete(partnerSessions).where(eq(partnerSessions.partnerUserId, partnerUserId));
}

type PasswordChangeResult =
  | { ok: true; /** The replacement session token; the old one is dead. */ token: string }
  | { ok: false; refusal: "wrong_password" | "password_too_short" };

/**
 * The current password is required even with a valid session, or walking past an unlocked screen is enough
 * to lock the owner out. Every session is deleted, the caller's included, and a fresh one is returned, in
 * case the old token leaked. Any outstanding invite or reset link is burnt too, or whoever holds that mail
 * could set the password again.
 */
export async function changePartnerPassword(
  db: DbOrTx,
  input: {
    partnerUserId: string;
    currentPassword: string;
    newPassword: string;
  },
  meta: PortalSessionMeta = {},
): Promise<PasswordChangeResult> {
  if (input.newPassword.length < MIN_PORTAL_PASSWORD_LENGTH) {
    return { ok: false, refusal: "password_too_short" };
  }
  const row = (
    await db
      .select({ id: partnerUsers.id, passwordHash: partnerUsers.passwordHash })
      .from(partnerUsers)
      .where(eq(partnerUsers.id, input.partnerUserId))
      .limit(1)
  )[0];
  if (!row || !(await verifyUserPassword(row.passwordHash, input.currentPassword))) {
    await writeAudit(db, {
      actorPartnerUserId: row?.id ?? null,
      action: "portal.password_change_failed",
      entityType: "partner_user",
      entityId: input.partnerUserId,
    }).catch(() => {});
    return { ok: false, refusal: "wrong_password" };
  }

  await db
    .update(partnerUsers)
    .set({
      passwordHash: await hashPassword(input.newPassword),
      // Burn any live invite or reset link; see the note above.
      inviteTokenHash: null,
      inviteExpiresAt: null,
      updatedAt: new Date(),
    })
    .where(eq(partnerUsers.id, input.partnerUserId));
  // This session included: the token that was live before the change must not survive it.
  await revokePartnerSessions(db, input.partnerUserId);
  const token = await createPartnerSession(db, input.partnerUserId, meta);
  await writeAudit(db, {
    actorPartnerUserId: input.partnerUserId,
    action: "portal.password_changed",
    entityType: "partner_user",
    entityId: input.partnerUserId,
  }).catch(() => {});
  return { ok: true, token };
}

type PartnerLoginResult =
  | { ok: true; token: string; session: PortalSession }
  | { ok: false };

/**
 * Above what a real person produces before using the reset link, far below what a guessing run needs.
 * Nothing is denied on it.
 */
const SIGNIN_BURST_THRESHOLD = 8;
const SIGNIN_BURST_WINDOW_MS = 15 * 60_000;

/**
 * Stands in for an account that does not exist, so the failure path costs the same either way. Not
 * `"unknown"`, which is a real `entity_id` in this table and would scan every anonymous failure.
 */
const UNMATCHABLE_ENTITY_ID = "__no_such_partner_user__";

/**
 * A budget, not one push per window: an attacker could spend a single push with eight cheap failures on
 * one account and silence the alert about another.
 */
const SIGNIN_BURST_PUSH_BUDGET = 5;

/**
 * An alert instead of a lockout: a per-account limit would be filled by an attacker's failures and refuse
 * the real partner. One alert per account per window, and a budget of pushes across all accounts, gated on
 * the audit row so it holds across workers and restarts. The audit row is written on every burst
 * regardless.
 */
async function alertOnSigninBurst(
  db: DbOrTx,
  partnerUserId: string | null,
  email: string,
  partnerName: string,
): Promise<void> {
  const since = new Date(Date.now() - SIGNIN_BURST_WINDOW_MS);

  // Called for an unknown address too, so a known and an unknown one take the same time: an unknown address
  // probes an id that cannot exist and pays the same indexed read.
  const [failures] = await db
    .select({ n: count() })
    .from(auditEvents)
    .where(
      and(
        eq(auditEvents.action, "portal.signin_failed"),
        eq(auditEvents.entityId, partnerUserId ?? UNMATCHABLE_ENTITY_ID),
        gt(auditEvents.createdAt, since),
      ),
    );
  // No alert for an unknown address: there is no limit to how many there are.
  if (!partnerUserId) return;
  if ((failures?.n ?? 0) < SIGNIN_BURST_THRESHOLD) return;

  // Read before writing our own row, or both gates close against themselves.
  const raised = await db
    .select({ entityId: auditEvents.entityId, after: auditEvents.after })
    .from(auditEvents)
    .where(and(eq(auditEvents.action, "portal.signin_burst"), gt(auditEvents.createdAt, since)));

  // Decided by presence, not by the count landing exactly on the threshold: two failures racing each other
  // step the total from 7 to 9 and past an equality test.
  if (raised.some((r) => r.entityId === partnerUserId)) return;

  const spent = raised.filter((r) => r.after?.notified === true).length;
  const notify = spent < SIGNIN_BURST_PUSH_BUDGET;

  await writeAudit(db, {
    actorPartnerUserId: partnerUserId,
    action: "portal.signin_burst",
    entityType: "partner_user",
    entityId: partnerUserId,
    after: {
      email,
      partnerName,
      failures: failures?.n ?? SIGNIN_BURST_THRESHOLD,
      windowMinutes: SIGNIN_BURST_WINDOW_MS / 60_000,
      notified: notify,
    },
  });

  if (!notify) return;
  await notifyUsers(db, "admins", {
    title: "Partner portal sign-in attempts",
    body: `${failures?.n ?? SIGNIN_BURST_THRESHOLD} failed sign-ins for ${email} (${partnerName}) in the last ${SIGNIN_BURST_WINDOW_MS / 60_000} minutes.`,
    url: "/settings/audit",
  });
}

/**
 * One opaque failure: "no such account", "wrong password" and "disabled" must be indistinguishable in
 * message and timing, since this is a public door. Staff sign-in differs on purpose.
 */
export async function loginPartner(
  db: DbOrTx,
  email: string,
  password: string,
  meta: PortalSessionMeta = {},
): Promise<PartnerLoginResult> {
  const normalized = email.trim().toLowerCase();
  const rows = await db
    .select({
      id: partnerUsers.id,
      partnerId: partnerUsers.partnerId,
      email: partnerUsers.email,
      name: partnerUsers.name,
      passwordHash: partnerUsers.passwordHash,
      partnerName: partners.name,
    })
    .from(partnerUsers)
    .innerJoin(partners, eq(partners.id, partnerUsers.partnerId))
    .where(
      and(
        // lower(email) is the expression the uniqueness index is built on, so a lookup never misses a row over its
        // case.
        eq(sql`lower(${partnerUsers.email})`, normalized),
        // The same three gates as a session lookup.
        partnerIsAdmissible(),
      ),
    )
    .limit(1);
  const row = rows[0];

  // No account and no hash both pay the same argon2 cost as a wrong password (`verifyUserPassword` burns a
  // hash on a null one), so neither answers faster.
  const authenticated = await verifyUserPassword(row?.passwordHash ?? null, password);

  // `!row` is implied by `!authenticated`; naming it keeps the narrowing below.
  if (!row || !authenticated) {
    // The attempted address stays internal and is never echoed to the browser. The row names nobody when the
    // address is unknown.
    await writeAudit(db, {
      actorPartnerUserId: row?.id ?? null,
      action: "portal.signin_failed",
      entityType: "partner_user",
      entityId: row?.id ?? "unknown",
      after: { email: normalized, ip: meta.ip ?? null },
    }).catch(() => {});
    // Called either way: branching here would leak which addresses exist.
    await alertOnSigninBurst(db, row?.id ?? null, normalized, row?.partnerName ?? "").catch(
      () => {},
    );
    return { ok: false };
  }

  const token = await createPartnerSession(db, row.id, meta);
  await db
    .update(partnerUsers)
    .set({
      lastLoginAt: new Date(),
      // A remembered password burns the reset link that was asked for, or a seven-day credential stays in an
      // inbox.
      inviteTokenHash: null,
      inviteExpiresAt: null,
      updatedAt: new Date(),
    })
    .where(eq(partnerUsers.id, row.id));
  await writeAudit(db, {
    actorPartnerUserId: row.id,
    action: "portal.signin",
    entityType: "partner_user",
    entityId: row.id,
    after: { ip: meta.ip ?? null },
  }).catch(() => {});

  return {
    ok: true,
    token,
    session: {
      partnerUserId: row.id,
      partnerId: row.partnerId,
      email: row.email,
      name: row.name,
      partnerName: row.partnerName,
    },
  };
}
