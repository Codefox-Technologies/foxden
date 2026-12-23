import type { AppId } from "@codefox/shared/contracts/events.ts";
import { NOT_SHIPPED } from "@/lib/console-apps";

/**
 * Becoming an Owner (`management: owner`) gives every connected product at "Can manage". This is the one
 * exception to "a role is never mapped across apps": `admin` below is each product's own word for the people
 * who manage it, written verbatim. Nothing may be added that turns another word of one app into a word of
 * another.
 * An item marked private stays private to its author and the people named on it, for an Owner too.
 */

/** Each product's own word for "can manage". */
export const MANAGES = "admin";

/** Pulse's own membership roles decide what a person does there; an Owner is admitted by hand. */
const LEFT_ALONE: readonly AppId[] = NOT_SHIPPED;

/** The console is not a product, and its level is the Owner's own. */
export function ownerManages(app: AppId): boolean {
  return app !== "management" && !LEFT_ALONE.includes(app);
}

/**
 * Empty for anybody who is not an Owner. An Owner from before the rule, or on the day a product is connected,
 * is behind until an Owner applies it from People: giving access by deploying would be a change nobody chose.
 */
export function ownerIsBehind(held: ReadonlyArray<{ app: AppId; role: string }>, products: readonly AppId[]): AppId[] {
  if (!held.some((grant) => grant.app === "management" && grant.role === "owner")) return [];
  return products.filter((app) => !held.some((grant) => grant.app === app && grant.role === MANAGES));
}

export const OWNER_MANAGES_ALL = "An Owner can manage every product. To change this, change their level for Admin first.";
