import { levelChip, ROLE_COPY } from "@codefox/shared/access";
import type { ProductRole } from "@/lib/auth/roles";

/**
 * The level a person reads for a Cape role, never the stored word (Dorian's fresh-install report found the rail
 * printing "admin" under the Owner's name and Setup saying "1 admin"). A manager and an agent wear the suite's chips
 * (`levelChip`: "Manager", "Member", as Fennec's rail does); a team lead is "Team lead", Admin's word for Cape's `lead`.
 * `count` makes it a plural for a reading ("0 Team leads"). Its own file, outside lib/auth, because the screens
 * bundle it and lib/auth is server-only (scripts/browser/server-only.txt).
 */
export function roleWord(role: ProductRole, count = 1): string {
  const word = role === "lead" ? "Team lead" : levelChip(role === "admin" ? "admin" : "member");
  return count === 1 ? word : `${word}s`;
}

/**
 * A count of people at a level, in the words a screen uses for the level itself (ROLE_COPY's "Can use" and "Can manage",
 * Cape's "Team lead"): "2 people can use", "1 team lead". The chips in `roleWord` stay for a person's own mark.
 */
export function roleCount(role: ProductRole, count: number): string {
  if (role === "lead") return `${count} ${count === 1 ? "team lead" : "team leads"}`;
  return `${count} ${count === 1 ? "person" : "people"} ${ROLE_COPY[role === "admin" ? "admin" : "member"].label.toLowerCase()}`;
}
