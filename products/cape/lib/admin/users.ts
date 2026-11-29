import { and, asc, eq, isNull, sql } from "drizzle-orm";
import { z } from "zod/v3";
import { canChangeRole, canSetActive } from "@codefox/shared/access";
import { linkTokenDigest, linkTtlDays } from "@codefox/shared/auth/link-token.ts";
import { newToken } from "@codefox/shared/auth/tokens.ts";
import { asMember, PRODUCT_ROLES, productRole, storedRole, type ProductRole } from "@/lib/auth/roles";
import { env } from "@/lib/config/env";
import { db } from "@/lib/db/client";
import { sessions, userInvites, users } from "@/lib/db/schema/auth";
import { newId } from "@/lib/ids";
import { logAccess } from "./access-log";

/**
 * Users and roles (`03` §3.6; `00` §5 M1 "users + roles (agent, lead,
 * admin)"). Roles map onto the suite's `admin | member` as `lib/auth/roles.ts`
 * says; the last-admin rule is `@codefox/shared/access`'s `canChangeRole` /
 * `canSetActive`, asked under one advisory lock (the Corsac device: a row lock
 * would deadlock two admins demoting each other).
 *
 * An invitation creates the account at once, with its role decided up front
 * and no password; the one-time link sets the
 * name and password. M1 sends no email — the URL is returned once.
 */
/**
 * `active` is "not deactivated"; an invitee nobody has accepted yet is `invitedAt` too, and cannot sign in until they
 * do — the screen says so rather than "Active". `inviteExpiresAt`: when the newest open link stops working (null when
 * none is open: used, or the account was made before links were kept), so an expired invitation is said, not shown as
 * waiting for ever.
 */
export interface AdminUser { id: string; email: string; name: string | null; role: ProductRole; active: boolean; invitedAt: string | null; inviteExpiresAt?: string | null }
type Row = typeof users.$inferSelect;

export const shapeUser = (u: Row, inviteExpiresAt: Date | null = null): AdminUser => ({
  id: u.id, email: u.email, name: u.name || null, role: productRole(u), active: u.deactivatedAt === null,
  // Only while the invitation is still open; an accepted invite is history.
  invitedAt: u.invitedAt && !u.inviteAcceptedAt ? u.invitedAt.toISOString() : null,
  inviteExpiresAt: u.invitedAt && !u.inviteAcceptedAt && inviteExpiresAt ? inviteExpiresAt.toISOString() : null,
});

export async function listUsers(): Promise<AdminUser[]> {
  const open = await db.select({ userId: userInvites.userId, expiresAt: sql<Date>`max(${userInvites.expiresAt})` }).from(userInvites)
    .where(isNull(userInvites.usedAt)).groupBy(userInvites.userId);
  const expiry = new Map(open.map(o => [o.userId, o.expiresAt ? new Date(o.expiresAt) : null]));
  return (await db.select().from(users).orderBy(asc(users.createdAt), asc(users.id))).map(u => shapeUser(u, expiry.get(u.id) ?? null));
}

// Distinct from bootstrap's first-admin key (874_233_901) and every other product's.
const ROLE_LOCK_KEY = 874_233_914;
export const INVITE_TTL_DAYS = linkTtlDays("capeInvite");

export const invitePost = z.object({ email: z.string().trim().toLowerCase().email().max(254), role: z.enum(PRODUCT_ROLES) }).strict();
export const userPatch = z.object({ role: z.enum(PRODUCT_ROLES).optional(), active: z.boolean().optional() }).strict()
  .refine(p => p.role !== undefined || p.active !== undefined, "role_or_active_required");

export function inviteUrl(token: string): string {
  const base = env().CAPE_CONSOLE_ORIGIN ?? env().BASE_URL;
  return new URL(`/invite/${token}`, base).href;
}

export async function inviteUser(actor: { userId: string; req: Request }, body: z.infer<typeof invitePost>):
  Promise<{ status: "ok"; user: AdminUser; inviteUrl: string } | { status: "exists" }> {
  const token = newToken();
  return db.transaction(async tx => {
    // Case-insensitive: /setup stores the address as typed.
    const [clash] = await tx.select({ id: users.id }).from(users).where(sql`lower(${users.email}) = ${body.email}`).limit(1);
    if (clash) return { status: "exists" } as const;
    const [user] = await tx.insert(users).values({ id: newId("usr"), email: body.email, name: "", ...storedRole(body.role),
      invitedAt: sql`clock_timestamp()` }).onConflictDoNothing().returning();
    if (!user) return { status: "exists" } as const;
    await tx.insert(userInvites).values({ id: newId("uiv"), email: body.email, tokenHash: linkTokenDigest(token), invitedBy: actor.userId, userId: user.id,
      expiresAt: sql`clock_timestamp() + ${INVITE_TTL_DAYS} * interval '1 day'` });
    await logAccess(tx, { userId: actor.userId, action: "admin.user.invite", subject: `user:${user.id}`, req: actor.req,
      detail: { email: body.email, role: body.role } });
    const [invite] = await tx.select({ expiresAt: userInvites.expiresAt }).from(userInvites).where(eq(userInvites.userId, user.id));
    return { status: "ok", user: shapeUser(user, invite?.expiresAt ?? null), inviteUrl: inviteUrl(token) } as const;
  });
}

/**
 * A new link for an invitation nobody has accepted — the old one expired (7 days) or was lost. Before, the account was
 * a dead end on a password-only install: inviting the address again was refused (`exists`) and nothing issued a link.
 * Every earlier link of theirs stops working; the new one is returned once, like an invite's. Access-logged.
 */
export async function reissueInvite(actor: { userId: string; req: Request }, id: string):
  Promise<{ status: "ok"; user: AdminUser; inviteUrl: string } | { status: "not_found" } | { status: "not_invited" }> {
  const token = newToken();
  return db.transaction(async tx => {
    const [user] = await tx.select().from(users).where(eq(users.id, id)).for("update");
    if (!user) return { status: "not_found" } as const;
    if (!user.invitedAt || user.inviteAcceptedAt || user.deactivatedAt) return { status: "not_invited" } as const;
    await tx.update(userInvites).set({ usedAt: sql`clock_timestamp()` }).where(and(eq(userInvites.userId, id), isNull(userInvites.usedAt)));
    const [invite] = await tx.insert(userInvites).values({ id: newId("uiv"), email: user.email.toLowerCase(), tokenHash: linkTokenDigest(token), invitedBy: actor.userId, userId: id,
      expiresAt: sql`clock_timestamp() + ${INVITE_TTL_DAYS} * interval '1 day'` }).returning({ expiresAt: userInvites.expiresAt });
    const [updated] = await tx.update(users).set({ invitedAt: sql`clock_timestamp()` }).where(eq(users.id, id)).returning();
    await logAccess(tx, { userId: actor.userId, action: "admin.user.invite", subject: `user:${id}`, req: actor.req, detail: { email: user.email, reissued: true } });
    return { status: "ok", user: shapeUser(updated, invite.expiresAt), inviteUrl: inviteUrl(token) } as const;
  });
}

export type PatchUserResult = { status: "ok"; user: AdminUser } | { status: "not_found" } | { status: "last_admin" } | { status: "agent_member_only" };

/**
 * Who made a change: a Cape admin in a request, or Codefox Admin (`PEOPLE_MANAGED_BY=admin`, `./people-from-admin.ts`),
 * which is no Cape user and is logged by name (0087). Either way the same lock and last-admin rule apply.
 */
export type UserActor = { userId: string; req: Request } | { via: "codefox-admin" };

export async function patchUser(actor: UserActor, id: string, patch: z.infer<typeof userPatch>): Promise<PatchUserResult> {
  return db.transaction(async tx => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(${ROLE_LOCK_KEY})`);
    const rows = await tx.select().from(users);
    const target = rows.find(r => r.id === id);
    if (!target) return { status: "not_found" } as const;
    const members = rows.map(asMember);
    const changes: Partial<typeof users.$inferInsert> = {};
    if (patch.role !== undefined) {
      const next = storedRole(patch.role);
      // An agent (0089) is the lowest member role, always: not an admin (§5b rule 2), not a lead (rule 3, management).
      if (target.kind === "agent" && productRole(next) !== "agent") return { status: "agent_member_only" } as const;
      // lead ↔ agent keeps the shared role; only admin ↔ member asks the guard.
      if (next.role !== target.role && canChangeRole(members, id, next.role).reason === "last-admin") return { status: "last_admin" } as const;
      Object.assign(changes, next);
    }
    let deactivated = false;
    if (patch.active !== undefined && patch.active !== (target.deactivatedAt === null)) {
      // Asked of the snapshot as it would be after a role change in the same request.
      const after = members.map(m => m.id === id && changes.role ? { ...m, role: changes.role } : m);
      if (canSetActive(after, id, patch.active).reason === "last-admin") return { status: "last_admin" } as const;
      changes.deactivatedAt = patch.active ? null : new Date();
      deactivated = !patch.active;
    }
    const [updated] = Object.keys(changes).length ? await tx.update(users).set(changes).where(eq(users.id, id)).returning() : [target];
    // Signed out everywhere (`MEMBERSHIP_COPY.deactivateConfirm`); the console session is ended by the caller.
    if (deactivated) await tx.delete(sessions).where(eq(sessions.userId, id));
    const detail = { before: { role: productRole(target), active: target.deactivatedAt === null }, patch };
    await logAccess(tx, "via" in actor
      ? { userId: null, app: actor.via, action: "admin.user.update", subject: `user:${id}`, detail }
      : { userId: actor.userId, action: "admin.user.update", subject: `user:${id}`, req: actor.req, detail });
    return { status: "ok", user: shapeUser(updated) } as const;
  });
}

export type AcceptInviteResult = { status: "ok"; userId: string } | { status: "invalid" };

/** The one-time link: set the name and password, once, before it expires, on an account still switched on. */
export async function acceptInvite(token: string, name: string, passwordHash: string): Promise<AcceptInviteResult> {
  return db.transaction(async tx => {
    const [invite] = await tx.select().from(userInvites).where(eq(userInvites.tokenHash, linkTokenDigest(token))).for("update");
    if (!invite || invite.usedAt || !invite.userId || invite.expiresAt.getTime() <= Date.now()) return { status: "invalid" } as const;
    const [user] = await tx.select().from(users).where(eq(users.id, invite.userId)).for("update");
    if (!user || user.deactivatedAt || user.inviteAcceptedAt || user.kind === "agent") return { status: "invalid" } as const;
    await tx.update(userInvites).set({ usedAt: sql`clock_timestamp()` }).where(eq(userInvites.id, invite.id));
    await tx.update(users).set({ name, passwordHash, inviteAcceptedAt: sql`clock_timestamp()` }).where(eq(users.id, user.id));
    return { status: "ok", userId: user.id } as const;
  });
}
