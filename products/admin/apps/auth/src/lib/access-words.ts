import { APP_ROLE_VOCABULARY } from "@codefox/shared/auth/grants.ts";
import type { AppId } from "@codefox/shared/contracts/events.ts";

/**
 * What a person reads for a level of access (product owner).
 *
 * One role runs the suite, the Owner, and it is this console's. Inside a product nobody is called an admin: a
 * person can use it, can manage it, or (Fennec, Cape) leads a team in it. The stored words do not change
 * (`APP_ROLE_VOCABULARY`: `admin`, `member`, Fennec's `manager`, this console's `owner`), and they are still each
 * product's own, never mapped onto one another (invariant 2). This is the label beside the stored word, nothing more.
 */
const PRODUCT_LEVELS: Readonly<Record<string, string>> = {
  admin: "Can manage",
  manager: "Team lead",
  lead: "Team lead",
  member: "Can use",
  guest: "Shared boards only",
};

/** This console's own two words: an Owner changes things, a member only looks. */
const CONSOLE_LEVELS: Readonly<Record<string, string>> = {
  owner: "Owner",
  member: "View only",
};

export const NO_ACCESS = "No access";

/**
 * A product's levels as a picker lists them, after "No access": least first (Can use, Team lead, Can manage). The
 * stored vocabulary is most powerful first (`APP_ROLE_VOCABULARY`), which a reader takes as the wrong way up.
 */
export function levelsLeastFirst(app: AppId): readonly string[] {
  return [...APP_ROLE_VOCABULARY[app]].reverse();
}

export function levelLabel(app: AppId | string, role: string): string {
  const said = (app === "management" ? CONSOLE_LEVELS : PRODUCT_LEVELS)[role];
  return said ?? role.replace(/^./, (letter) => letter.toUpperCase());
}

/** The level in one word, for a cell of the People table, where the column already names the product. */
const SHORT: Readonly<Record<string, string>> = { "Can manage": "Manage", "Team lead": "Lead", "Can use": "Use", "View only": "View" };
export function levelShort(app: AppId | string, role: string): string {
  const said = levelLabel(app, role);
  return SHORT[said] ?? said;
}

/** How strongly a level is drawn: the people who run a thing, the people who lead in it, everybody else. */
export function levelTone(app: AppId | string, role: string): "accent" | "info" | "neutral" {
  if (role === "owner" || role === "admin") return "accent";
  if (role === "manager" || role === "lead") return "info";
  return "neutral";
}

