/**
 * Whether someone sees the team's numbers and records (PLAT-07; Corwin):
 * an admin, or a member an admin let see the team on Settings > People
 * (`users.sees_team`, migration 0206). Every gate that lets an admin READ team
 * data asks this; every gate that changes the setup still asks for an admin.
 */
export function seesTeam(user: { role: string; seesTeam?: boolean | null }): boolean {
  return user.role === "admin" || user.seesTeam === true;
}
