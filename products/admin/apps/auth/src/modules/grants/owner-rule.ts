import type { AppId } from "@codefox/shared/contracts/events.ts";
import { NOT_SHIPPED } from "@/lib/console-apps";

/**
 * The Owner can manage every product (product owner).
 *
 * The suite has one role that runs it, Admin's `management: owner`, and there is no separate step to give that
 * person each product: becoming an Owner gives them every connected product at the level "Can manage". This is the
 * one sanctioned reading of invariant 2's exception (`management` is the console's own vocabulary): `admin` below
 * is each product's own word for the people who manage it, present in every product's vocabulary and written
 * verbatim, exactly as the first-run bootstrap has always written it. Nothing here turns any other word of one app
 * into a word of another, and nothing may be added that does.
 *
 * What the rule does not reach: an item marked private stays private to its author and the people named on it, in
 * every product, for an Owner too.
 */

/** Each product's own word for "can manage". */
export const MANAGES = "admin";

/**
 * Products the rule leaves alone. Pulse is Codefox's internal delivery tool, not part of the released suite: its own
 * membership roles decide what a person does there, and an Owner is admitted to it by hand like anybody else.
 */
const LEFT_ALONE: readonly AppId[] = NOT_SHIPPED;

/** Does the rule give an Owner this product? The console itself is not a product, and its level is the Owner's own. */
export function ownerManages(app: AppId): boolean {
  return app !== "management" && !LEFT_ALONE.includes(app);
}

/**
 * The connected products an Owner does not manage yet, from the grants they hold. Empty for anybody who is not an
 * Owner. Someone made an Owner from now on is never behind; an Owner from before the rule, and any Owner on the day a
 * product is connected, is, until an Owner applies it from People. Applying it is a person's act on purpose: giving
 * people access by deploying would be an access change nobody chose.
 */
export function ownerIsBehind(held: ReadonlyArray<{ app: AppId; role: string }>, products: readonly AppId[]): AppId[] {
  if (!held.some((grant) => grant.app === "management" && grant.role === "owner")) return [];
  return products.filter((app) => !held.some((grant) => grant.app === app && grant.role === MANAGES));
}

/** The sentence a refusal and the console both say. */
export const OWNER_MANAGES_ALL = "An Owner can manage every product. To change this, change their level for Admin first.";
