import { asc } from "drizzle-orm";
import { MEMBERSHIP_COPY } from "@codefox/shared/access/copy.ts";
import { isLastActiveAdmin, isRole, MembershipError, memberStatus, type Role } from "@codefox/shared/access/membership.ts";
import { peopleChangeRefusal } from "@codefox/shared/access/people-master.ts";
import { AlreadyHereError, createInvite, revokeInvite } from "@/lib/auth/invite";
import { canManage } from "@/lib/auth/require";
import type { User } from "@/lib/auth/session";
import { HEAD } from "@/lib/brand/head";
import { adminPeopleUrl } from "@/lib/config/env";
import type { Db, DbOrTx } from "@/lib/db/client";
import { users } from "@/lib/db/schema";
import { changeRole } from "./people-from-admin";

/**
 * Who is in Growth and at which level: one function per change, so the People page and the MCP tools keep one set of
 * rules. Each asks for a person who can manage Growth, and refuses while Foxden Admin manages people, naming where to
 * make the change.
 */

export interface Refused {
  error: string;
}

export const isRefused = (v: object): v is Refused => "error" in v;

export const MANAGE_PEOPLE_REFUSAL = `Only a person who can manage ${HEAD.name} can change who is in it.`;

/** Why `by` may not change who is in Growth, or null when they may. */
export function peopleChangeRefusalFor(by: Pick<User, "role">): string | null {
  if (!canManage(by)) return MANAGE_PEOPLE_REFUSAL;
  const admin = adminPeopleUrl();
  return admin ? peopleChangeRefusal(admin) : null;
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * Invite someone at a level: the invitation's link is the only way in and replaces any open one for the address. The
 * token comes back for the screen, which shows the link once; a tool never answers with it.
 */
export async function inviteMember(
  db: Db,
  by: User,
  input: { email: string; role: Role },
): Promise<Refused | { id: string; email: string; role: Role; token: string; expiresAt: Date }> {
  const no = peopleChangeRefusalFor(by);
  if (no) return { error: no };
  const email = input.email.trim();
  if (!EMAIL.test(email)) return { error: "Enter an email address, like name@example.com." };
  try {
    return { ...(await createInvite(db, by, { email, role: input.role })), role: input.role };
  } catch (err) {
    if (err instanceof AlreadyHereError) return { error: err.message };
    throw err;
  }
}

/** `withdrawn` says whether one was open. */
export async function withdrawInvitation(db: Db, by: User, inviteId: string): Promise<Refused | { withdrawn: boolean }> {
  const no = peopleChangeRefusalFor(by);
  if (no) return { error: no };
  return { withdrawn: await revokeInvite(db, by, inviteId) };
}

export async function setMemberLevel(db: Db, by: User, userId: string, level: string): Promise<Refused | { changed: boolean; role: Role }> {
  const no = peopleChangeRefusalFor(by);
  if (no) return { error: no };
  if (!isRole(level)) return { error: "That is not a level." };
  try {
    return { changed: await changeRole(db, userId, level, { type: "user", id: by.id }), role: level };
  } catch (err) {
    if (err instanceof MembershipError) {
      if (err.reason === "last-admin") return { error: MEMBERSHIP_COPY.lastAdmin };
      if (err.reason === "agent-admin") return { error: `An agent can use ${HEAD.name}, never manage it.` };
      return { error: "That person is no longer here." };
    }
    throw err;
  }
}

export async function memberRows(db: DbOrTx, you: string) {
  const rows = await db
    .select({ id: users.id, name: users.name, email: users.email, role: users.role, kind: users.kind, createdAt: users.createdAt })
    .from(users)
    .orderBy(asc(users.createdAt));
  // As the level write will read them (`changeRoleLocked`).
  const members = rows.map((r) => ({ id: r.id, email: r.email, role: r.role, kind: r.kind, status: memberStatus({}) }));
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    email: r.email,
    role: r.role,
    agent: r.kind === "agent",
    joined: r.createdAt,
    onlyManager: isLastActiveAdmin(members, r.id),
    you: r.id === you,
  }));
}
