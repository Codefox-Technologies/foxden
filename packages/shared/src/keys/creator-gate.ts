/**
 * An API key stops working when whoever minted it loses access: a key that outlives its creator's access is a back
 * door. In order: the creator's row is gone (`creator_removed`); the product's own switch is off (`creator_off`);
 * Admin's feed denies them (`creator_off`, only under `ACCESS_ENFORCEMENT=enforce`; shadow mode logs it).
 * Not whether the key is live, nor what it may reach. No database and no env here.
 */

import { type AccessDecision, logAccessDecision } from "../auth/grants.ts";

/** Why a live key is refused for its creator. These are wire format: a 401's `code`. */
export const CREATOR_REFUSALS = ["creator_removed", "creator_off"] as const;
export type CreatorRefusal = (typeof CREATOR_REFUSALS)[number];

export interface KeyCreatorGate<TCreator> {
  /** The product's one read of the creator by id (`apiKeys.createdBy`), or null when there is no such row. */
  findCreator: (createdBy: string) => Promise<TCreator | null | undefined>;
  /** Suspended, deactivated or disabled. Omit it only where the product has no such switch. */
  isSwitchedOff?: (creator: TCreator) => boolean;
  /** `productAccessFeed`'s `decideAccess`. Omit it only where the product consumes no feed. */
  decideAccess?: (userId: string) => Promise<AccessDecision>;
  /** Where the feed's refusals and shadow warnings go. Defaults to the console. */
  logger?: { warn: (message: string) => void };
}

export interface CreatorCheckOptions {
  /**
   * Skip Admin's feed for this one key, only where Admin can hold no grant for it: Corsac's box-made Fennec link
   * key. The product's own switch still applies.
   */
  skipFeed?: boolean;
}

/**
 * Null when the creator may still use the product. Call it on every key authentication, after the key store
 * accepted the key and before any scope check, so a refused key is a 401 and never a 403.
 */
export async function keyCreatorRefusal<TCreator>(
  createdBy: string,
  gate: KeyCreatorGate<TCreator>,
  options: CreatorCheckOptions = {},
): Promise<CreatorRefusal | null> {
  const creator = await gate.findCreator(createdBy);
  if (!creator) return "creator_removed";
  if (gate.isSwitchedOff?.(creator)) return "creator_off";
  if (gate.decideAccess && !options.skipFeed) {
    if (!logAccessDecision(createdBy, await gate.decideAccess(createdBy), gate.logger)) return "creator_off";
  }
  return null;
}

/**
 * The 401 `detail`. `product` is the name a person reads; `mintWhere` is where a replacement is minted. Never echo
 * the presented token.
 */
export function creatorRefusalDetail(
  refusal: CreatorRefusal,
  product: string,
  mintWhere = "Settings, API keys",
): string {
  return refusal === "creator_removed"
    ? `This API key no longer works: the person who created it is no longer a ${product} user. Someone who can use ${product} can mint a replacement in ${mintWhere}`
    : `This API key no longer works: the person who created it no longer has access to ${product} (switched off, suspended, or their access was removed). Someone who can use ${product} can mint a replacement in ${mintWhere}`;
}

