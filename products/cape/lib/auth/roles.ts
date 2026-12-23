import { memberStatus, type Member, type Role } from "@codefox/shared/access";

/**
 * The suite's `Role` is `admin | member`, and it is what `users.role` stores. A team lead is a member with `users.team_lead`, not a
 * third role. An admin already holds every lead power, so SQL refuses the flag on one (`users_lead_is_member`).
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
