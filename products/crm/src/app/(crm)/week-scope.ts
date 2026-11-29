import type { SessionUser } from "@/modules/auth/service";
import { seesTeam } from "@/modules/auth/sees-team";

/** Resolve the subject without ever changing the signed-in actor. An admin or a manager (PLAT-07) picks anyone. */
export function weekScope(
  viewer: SessionUser,
  requested: string | undefined,
  people: Array<{ id: string; name: string; disabledAt: Date | null }>,
) {
  if (!seesTeam(viewer) || requested === "me") return viewer;
  if (!requested || requested === "team") return undefined;
  return people.find((person) => person.id === requested && !person.disabledAt) ?? viewer;
}
