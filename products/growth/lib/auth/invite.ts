import { and, asc, eq, gt, isNull, sql } from "drizzle-orm";
import { isRole, type Role } from "@codefox/shared/access/membership.ts";
import { createInviteStore } from "@codefox/shared/auth/invite-store.ts";
import { LINK_TTL_MS } from "@codefox/shared/auth/link-token.ts";
import { assertPasswordPolicy, hashPassword } from "@codefox/shared/auth/password.ts";
import { writeAudit } from "@/lib/audit/write";
import type { Db, DbOrTx } from "@/lib/db/client";
import { userInvites, users } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import type { User } from "./session";
import { HEAD } from "@/lib/brand/head";

/**
 * Invitations to a Growth that manages its own people. The link is shown once to the manager, who passes it on;
 * nothing is mailed. A person invited here who signs in through Admin instead takes the level at that first sign-in
 * (`claimInviteForEmail`).
 */
const invites = createInviteStore({ table: userInvites });

export const INVITE_TTL_MS = LINK_TTL_MS.corsacInvite;

export class AlreadyHereError extends Error {
  constructor() {
    super(`That address already belongs to somebody in ${HEAD.name}.`);
  }
}

export const invitePath = (token: string): string => `/invite/${token}`;

const addressIs = (email: string) => sql`lower(${userInvites.email}) = ${email}`;

async function accountAt(db: DbOrTx, email: string) {
  const [row] = await db.select({ id: users.id, kind: users.kind }).from(users).where(sql`lower(${users.email}) = ${email}`).limit(1);
  return row;
}

/** The raw token comes back once, for the link; only its digest is kept. */
export async function createInvite(
  db: Db,
  by: Pick<User, "id">,
  input: { email: string; role: Role },
): Promise<{ id: string; email: string; token: string; expiresAt: Date }> {
  const email = input.email.trim().toLowerCase();
  if (await accountAt(db, email)) throw new AlreadyHereError();
  return db.transaction(async (tx) => {
    await invites.revoke(tx, addressIs(email));
    const id = newId("inv");
    const issued = await invites.issue(tx, { ttlMs: INVITE_TTL_MS, values: { id, email, role: input.role, invitedBy: by.id } });
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "invite.created", targetType: "invite", targetId: id, meta: { role: input.role } });
    return { id, email, ...issued };
  });
}

/** Answers whether one was withdrawn. */
export async function revokeInvite(db: Db, by: Pick<User, "id">, inviteId: string): Promise<boolean> {
  return db.transaction(async (tx) => {
    const n = await invites.revoke(tx, eq(userInvites.id, inviteId));
    if (n > 0) await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "invite.revoked", targetType: "invite", targetId: inviteId });
    return n > 0;
  });
}

export async function openInvites(db: DbOrTx) {
  return db
    .select({ id: userInvites.id, email: userInvites.email, role: userInvites.role, expiresAt: userInvites.expiresAt })
    .from(userInvites)
    .where(and(isNull(userInvites.usedAt), isNull(userInvites.revokedAt), gt(userInvites.expiresAt, new Date())))
    .orderBy(asc(userInvites.expiresAt));
}

/** Unknown, used, withdrawn and lapsed all read the same: null. */
export async function findLiveInvite(db: DbOrTx, token: string) {
  return invites.findLive(db, token);
}

/**
 * Accept a link: the invitation is claimed in one statement (so two people cannot both accept it) and the account
 * made in one transaction. Null when the link is no longer open; `AlreadyHereError` when the address has an account
 * by now, with the invitation left as it was.
 */
export async function consumeInvite(db: Db, token: string, input: { name: string; password: string }): Promise<User | null> {
  assertPasswordPolicy(input.password); // Before any claim: a refused password never spends the link.
  const passwordHash = await hashPassword(input.password);
  return db.transaction(async (tx) => {
    const invite = await invites.findLive(tx, token);
    if (!invite) return null;
    const email = invite.email.trim().toLowerCase();
    if (await accountAt(tx, email)) throw new AlreadyHereError();
    const [claimed] = await invites.claim(tx, eq(userInvites.id, invite.id));
    if (!claimed) return null;
    await invites.revoke(tx, addressIs(email));
    const role: Role = isRole(claimed.role) ? claimed.role : "member";
    const [user] = await tx.insert(users).values({ id: newId("usr"), email, name: input.name.trim(), passwordHash, role }).returning();
    await writeAudit(tx, { actor: { type: "user", id: user!.id }, action: "invite.accepted", targetType: "invite", targetId: invite.id, meta: { role } });
    return user!;
  });
}

/**
 * The level a first sign-in through Admin was invited at: every open invitation for the address is marked used, and
 * the latest one's level is answered. Null for an address nobody invited.
 */
export async function claimInviteForEmail(db: DbOrTx, email: string): Promise<Role | null> {
  const claimed = await invites.claim(db, addressIs(email.trim().toLowerCase()));
  claimed.sort((a, b) => b.expiresAt.getTime() - a.expiresAt.getTime());
  const role = claimed[0]?.role;
  return role && isRole(role) ? role : null;
}
