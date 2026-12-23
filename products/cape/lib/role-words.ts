import { levelChip } from "@codefox/shared/access";
import type { ProductRole } from "@/lib/auth/roles";

/**
 * The level a person reads for a Cape role, never the stored word (Dorian's fresh-install report found the rail
 * printing "admin" under the Owner's name and Setup saying "1 admin"). A manager wears the suite's chip (`levelChip`:
 * "Manager", as Fennec's rail does); everyone else is an "Agent", the word Cape's screens use for the people taking calls
 * (the suite's "Member" says nothing in a call centre); a team lead is "Team lead", Admin's word for Cape's `lead`.
 * `count` makes it a plural for a reading ("0 Team leads"). Its own file, outside lib/auth, because the screens
 * bundle it and lib/auth is server-only (scripts/browser/server-only.txt).
 */
export function roleWord(role: ProductRole, count = 1): string {
  const word = role === "lead" ? "Team lead" : role === "admin" ? levelChip("admin") : "Agent";
  return count === 1 ? word : `${word}s`;
}
