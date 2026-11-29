import { memberStatus, type Member, type Role } from "@codefox/shared/access";

/**
 * Cape's three roles (`00` §5 M1: agent, lead, admin) in the product's words,
 * mapped onto the suite's membership vocabulary without forking it.
 *
 * The suite's `Role` is `admin | member` (`@codefox/shared/access`), and
 * it is what `users.role` stores: the
 * last-admin predicates, the console's grant vocabulary and every other
 * product read that pair. A team lead is not a third membership rung: it is a
 * **member with a product capability** (`users.team_lead`, 0014), the same way
 * `grants.ts` already describes Cape's own roles as "a product concern and not
 * this list". So:
 *
 *   admin → role `admin`
 *   lead  → role `member`, `team_lead` true
 *   agent → role `member`, `team_lead` false
 *
 * An admin already holds every lead power, so the flag on an admin would be a
 * second answer to one question; SQL refuses it (`users_lead_is_member`).
 */
export const PRODUCT_ROLES = ["admin", "lead", "agent"] as const;
export type ProductRole = typeof PRODUCT_ROLES[number];

export interface RoleBearer { role: Role; teamLead: boolean }

export function productRole(user: RoleBearer): ProductRole {
  if (user.role === "admin") return "admin";
  return user.teamLead ? "lead" : "agent";
}

export function storedRole(role: ProductRole): RoleBearer {
  return role === "admin" ? { role: "admin", teamLead: false } : { role: "member", teamLead: role === "lead" };
}

/** Team-lead powers (`00` §5): the live agent list, forced status, every call and recording. */
export function canLead(user: RoleBearer): boolean {
  return user.role === "admin" || user.teamLead;
}

/** The row `@codefox/shared/access`'s last-admin predicates read. An invitation
 * still pending is `invited`, and an invited admin does not count. */
export function asMember(row: { id: string; email: string; name: string; role: Role; deactivatedAt: Date | null;
  invitedAt: Date | null; inviteAcceptedAt: Date | null; kind?: "person" | "agent" }): Member {
  return { id: row.id, kind: row.kind ?? "person", email: row.email, name: row.name || null, role: row.role,
    status: memberStatus({ deactivatedAt: row.deactivatedAt, invitePendingAt: row.invitedAt && !row.inviteAcceptedAt ? row.invitedAt : null }) };
}
