/**
 * An admin, or a member an admin let see the team (`users.sees_team`). Every gate that lets somebody read
 * team data asks this; every gate that changes the setup must still ask for an admin.
 */
export function seesTeam(user: { role: string; seesTeam?: boolean | null }): boolean {
  return user.role === "admin" || user.seesTeam === true;
}
