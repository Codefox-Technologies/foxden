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
 * Partner Portal authentication (PRD P-1).
 *
 * Mirrors `modules/auth/service.ts` in shape and reuses its password primitives
 * verbatim, but resolves a different identity out of different tables under a
 * different key domain. The duplication is the point: `validateSession` joins
 * `users`, `validatePartnerSession` joins `partner_users`, and neither can
 * resolve the other's token. A page that forgets a check fails closed instead
 * of leaking the CRM to an external party.
 *
 * Shorter life than staff's 30 days — these are external accounts.
 *
 * ---
 * NO MCP TOOLS FOR THIS MODULE — the omission is deliberate, not an oversight.
 *
 * The house rule is that every new read service gets a matching MCP tool in the
 * same PR. It does not apply to `modules/portal`: Fennec's MCP surface is
 * staff-only, no partner is ever issued an `mcp_api_keys` row, and every
 * function here is meaningless without a partner session to scope it to. A
 * portal tool on the staff MCP server would be a function that either returns
 * nothing or returns another partner's data. Please do not "fix" this.
 */
const PARTNER_SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days

/** Re-exported so every existing caller keeps one import. See password-policy.ts. */
export { MIN_PORTAL_PASSWORD_LENGTH } from "./password-policy";

export interface PortalSession {
  partnerUserId: string;
  partnerId: string;
  email: string;
  name: string;
  /** The partner firm, for the portal header — never a staff-facing field. */
  partnerName: string;
}

interface PortalSessionMeta {
  ip?: string | null;
  userAgent?: string | null;
}

/**
 * The three gates of P-1, expressed once as a predicate rather than as three
 * checks a caller might forget. Every resolution of a partner identity — a
 * session lookup and a sign-in alike — goes through this, so revoking any one
 * of them takes effect on the very next request with no separate revocation
 * step to remember.
 *
 *  - `partner_users.disabled_at IS NULL` — the person's access.
 *  - `partners.status = 'active'`        — the relationship. A `pending` partner
 *    has no signed agreement; an `ended` one loses access the moment the status
 *    changes.
 *  - the partner's kind earns (referral, out of the box; the kind's role since
 *    migration 0175) — only those introduce business. A delivery or technology
 *    partner would sign in to an empty room.
 *
 * Deliberately NOT `decideAccess()`: that is the Codefox Auth staff-provisioning
 * feed, log-only since it locked out every staff user on 2026-08-03. Wiring an
 * external login to it would inherit a problem that has nothing to do with
 * partners.
 */
function partnerIsAdmissible() {
  return and(
    isNull(partnerUsers.disabledAt),
    eq(partners.status, "active"),
    kindEarnsSql(partners.kind),
  );
}

/**
 * Issue a session for an already-authenticated partner account. The raw token
 * is returned once (it goes in the cookie); only its keyed hash is stored, so a
 * DB dump yields nothing usable.
 */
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
 * Resolve a portal cookie to the partner it belongs to, or null.
 *
 * A staff `crm_session` token can never resolve here: it is hashed under a
 * different key domain AND lives in a different table. The reverse is equally
 * impossible. That is asserted by a test, because it is the whole safety
 * argument.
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

  // Best-effort liveness touch, at most once a minute — same as staff sessions.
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
 * Deletes **every** session an account holds. Used when a partner changes their
 * password (P-9), when an invite is redeemed, and when staff revoke access.
 *
 * There used to be an `exceptToken` parameter that kept the session doing the
 * changing, so a partner was not signed out by their own password change. That
 * is backwards for the reason the change is usually made: it left the one
 * credential that survived being the exact string that was live before it, so a
 * partner rotating a *leaked* token kept the leaked token. `changePartnerPassword`
 * mints a replacement instead and hands it back to the caller.
 */
export async function revokePartnerSessions(
  db: DbOrTx,
  partnerUserId: string,
): Promise<void> {
  await db.delete(partnerSessions).where(eq(partnerSessions.partnerUserId, partnerUserId));
}

type PasswordChangeResult =
  | { ok: true; /** The replacement session token — the old one is now dead. */ token: string }
  | { ok: false; refusal: "wrong_password" | "password_too_short" };

/**
 * The portal's one write (PRD P-0): a partner changing their own password.
 *
 * The current password is required even though the caller already holds a valid
 * session — a borrowed laptop is the ordinary case, and without it, walking
 * past an unlocked screen is enough to lock the owner out of their own account.
 *
 * **Every session is deleted, including the caller's, and a fresh one is
 * returned.** It used to keep the caller's token alive so they were not signed
 * out of the tab they were standing in — which meant the one credential that
 * survived a password change was the exact string that was live before it. A
 * partner changing their password *because that token leaked* (a proxy access
 * log that captured the Cookie header, a devtools screenshot in a support
 * thread, a shared machine) kept the leaked token working for the rest of its
 * seven days. Rotating costs one cookie write in the action and closes it.
 *
 * **The outstanding invite/reset link is burnt too.** `requestPortalPasswordReset`
 * writes a token good for seven days; setting a password by any other route left
 * it live, so anyone still holding that mail — a shared mailbox, a forwarded
 * thread — could set the password again afterwards and revoke the real
 * partner's sessions in the process. Changing your password has to mean the
 * links that could change it are dead.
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
      // Burn any live invite/reset link — see the note above.
      inviteTokenHash: null,
      inviteExpiresAt: null,
      updatedAt: new Date(),
    })
    .where(eq(partnerUsers.id, input.partnerUserId));
  // Every session, this one included: the token that was live before the change
  // must not be the one that survives it.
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
 * How many failures against ONE partner account, inside one window, read as an
 * attack rather than a person who forgot their password.
 *
 * Eight is above what a real person produces before using the reset link and
 * far below what a guessing run needs. The numbers are not load-bearing —
 * nothing is denied on them — so they are tuned for a useful signal, not for a
 * threshold somebody has to be exactly right about.
 */
const SIGNIN_BURST_THRESHOLD = 8;
const SIGNIN_BURST_WINDOW_MS = 15 * 60_000;

/**
 * Stands in for an account that does not exist, so the failure path costs the
 * same whether or not the address does. Not a real id shape and not `"unknown"`
 * — that string IS an `entity_id` this table uses, and probing it would scan
 * every anonymous failure ever recorded.
 */
const UNMATCHABLE_ENTITY_ID = "__no_such_partner_user__";

/**
 * How many burst alerts may actually reach a phone in one window.
 *
 * A budget, not a switch. "One push per window" is a switch, and an attacker
 * who knows any single partner address can flip it at the top of every window
 * with eight cheap failures against it — silencing the alert about a different
 * account, which is the attack this exists to catch. Five is more than the
 * admins will see in a quiet month and far fewer than a run over every partner
 * we have would send.
 */
const SIGNIN_BURST_PUSH_BUDGET = 5;

/**
 * Detection instead of a lockout, and the difference is the whole design.
 *
 * The portal has no per-account rate limit on purpose (see the note in
 * `app/portal/actions.ts`): a bucket keyed on the submitted address is filled
 * by attacker-supplied failures, so the refusal lands on the real partner. That
 * leaves a distributed run against one known address bounded only by the
 * password rule, argon2 and the IP key — thin, and previously unwatched. This
 * is the other half: nobody is locked out, an admin is told.
 *
 * Two separate bounds, because an alert an attacker can trigger at will is a
 * notification flood with extra steps:
 *
 *  - Per account: fires on the failure that *reaches* the threshold, so one
 *    sustained run produces one alert per window rather than one per attempt.
 *  - Globally: at most one push per window across every account, gated on the
 *    audit row rather than in-process state so it holds across workers and
 *    restarts. A run over a hundred known addresses still pushes once.
 *
 * The audit row is written on every burst regardless. It is the durable half —
 * pushes need VAPID configured and get read once, `portal.signin_burst` is
 * still queryable next week.
 */
async function alertOnSigninBurst(
  db: DbOrTx,
  partnerUserId: string | null,
  email: string,
  partnerName: string,
): Promise<void> {
  const since = new Date(Date.now() - SIGNIN_BURST_WINDOW_MS);

  // Called for an unknown address too, and the read below is why. This is the
  // first branch-dependent work on a path whose entire promise is that a known
  // and an unknown address are indistinguishable in timing — the same reason
  // the caller burns a dummy argon2 hash rather than skipping the verify. An
  // unknown address probes an id that cannot exist, so it pays the same indexed
  // read and finds the same nothing.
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
  // ...and gets nothing else. Alerting on unknown addresses would be unbounded
  // cardinality, and it is the KNOWN address the IP key cannot already see.
  if (!partnerUserId) return;
  if ((failures?.n ?? 0) < SIGNIN_BURST_THRESHOLD) return;

  // Read BEFORE writing our own row, or both gates close against themselves.
  const raised = await db
    .select({ entityId: auditEvents.entityId, after: auditEvents.after })
    .from(auditEvents)
    .where(and(eq(auditEvents.action, "portal.signin_burst"), gt(auditEvents.createdAt, since)));

  // One alert per account per window, decided by PRESENCE rather than by the
  // count landing exactly on the threshold. Two failures racing each other read
  // the same count and both write, so the window total steps from 7 to 9 and an
  // equality test is walked straight over — by the attacker, whose concurrency
  // it is. Presence cannot be stepped over.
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
 * Sign in with email + password, minting a session on success.
 *
 * Returns ONE opaque failure. Unlike staff sign-in — which deliberately
 * distinguishes "no account" / "SSO-only" / "wrong password" for an internal
 * 20-person tool — this is an external front door, where telling a stranger
 * which addresses have accounts is account enumeration. "No such account",
 * "wrong password" and "disabled" are indistinguishable to the caller, in both
 * the message and the timing.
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
        // Matched on lower(email), the same expression the uniqueness index is
        // built on — so a lookup can never miss a row that the index would have
        // considered a duplicate, whatever case the address was stored in.
        eq(sql`lower(${partnerUsers.email})`, normalized),
        // The same three gates as a session lookup: an account that could not
        // hold a session must not be able to open one either.
        partnerIsAdmissible(),
      ),
    )
    .limit(1);
  const row = rows[0];

  // No account and no hash (invited, not yet activated) both pay the same
  // argon2 cost as a wrong password — `verifyUserPassword` burns a hash on a
  // null one — so neither answers measurably faster: an enumeration oracle over
  // exactly the accounts an attacker most wants to find.
  const authenticated = await verifyUserPassword(row?.passwordHash ?? null, password);

  // `!row` is implied by `!authenticated`; naming it keeps the narrowing below.
  if (!row || !authenticated) {
    // Recorded so a brute-force run is visible in the audit trail. The row is
    // attributed to nobody when the address is unknown; the attempted address
    // stays internal and is never echoed to the browser.
    await writeAudit(db, {
      actorPartnerUserId: row?.id ?? null,
      action: "portal.signin_failed",
      entityType: "partner_user",
      entityId: row?.id ?? "unknown",
      after: { email: normalized, ip: meta.ip ?? null },
    }).catch(() => {});
    // Called either way, and only alerting for a real account — see the note on
    // the function. Branching HERE is what would leak which addresses exist.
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
      // A remembered password burns the reset link it was asked for. Otherwise
      // "I asked for a reset then remembered it" leaves a seven-day credential
      // sitting in an inbox for anyone who reaches that inbox later.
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
