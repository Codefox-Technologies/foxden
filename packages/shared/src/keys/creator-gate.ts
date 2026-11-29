/**
 * The creator gate: an API key stops working when the person or agent who
 * minted it loses access. The suite's one rule for every product that issues
 * keys (`packages/shared/AGENTS.md`, "API keys stop with their creator").
 *
 * **Why this is here.** A key acts as its creator, so a key that outlives its
 * creator's access is a back door: the person is suspended, or their grant is
 * revoked in Codefox Admin, and the integration they set up keeps reading and
 * writing as them. Corsac closed it first (0033), Pampas copied the idea in
 * #3112, and Fennec checked only its own `disabledAt` and never asked Admin's
 * feed. Three copies, three wordings, one of them missing half the rule. This is
 * the one copy.
 *
 * **What it decides, in order:**
 *
 * 1. The creator's row is gone: `creator_removed`. The feed is not asked, since
 *    there is nobody to ask about.
 * 2. The product's own switch is off (suspended, deactivated, disabled): that is
 *    `creator_off`. A product with no access feed has only this.
 * 3. Admin's access feed denies the creator (`decideAccess`, which denies only
 *    under `ACCESS_ENFORCEMENT=enforce`): `creator_off` too, logged through
 *    `logAccessDecision` so shadow mode reports what enforce would refuse.
 *
 * **What it does not decide**: whether the key is live (the key store's
 * `authenticate`), and what the key may reach (its scope, the product's own
 * rows). Roles do not narrow a key here; that stays each product's.
 *
 * Like `keys/api-keys.ts`, the table stays in the product: the gate takes the
 * product's own read of the creator and its own feed decision as functions, so
 * this module touches no database and reads no env.
 */

import { type AccessDecision, logAccessDecision } from "../auth/grants.ts";

/** Why a live key is refused for its creator. These are wire format: a 401's `code`. */
export const CREATOR_REFUSALS = ["creator_removed", "creator_off"] as const;
export type CreatorRefusal = (typeof CREATOR_REFUSALS)[number];

/** The status every creator refusal answers with: the key is not a valid credential any more. */
export const CREATOR_REFUSAL_STATUS = 401;

export interface KeyCreatorGate<TCreator> {
  /** The product's one read of the creator by id (`apiKeys.createdBy`), or null when there is no such row. */
  findCreator: (createdBy: string) => Promise<TCreator | null | undefined>;
  /**
   * The product's own switch on the creator: suspended, deactivated, disabled.
   * Omit it only where the product has none.
   */
  isSwitchedOff?: (creator: TCreator) => boolean;
  /**
   * Codefox Admin's access feed decision for the creator (`productAccessFeed`'s
   * `decideAccess`). Omit it only where the product consumes no feed; then the
   * product's own switch is the whole rule.
   */
  decideAccess?: (userId: string) => Promise<AccessDecision>;
  /** Where the feed's refusals and shadow warnings go. Defaults to the console. */
  logger?: { warn: (message: string) => void };
}

export interface CreatorCheckOptions {
  /**
   * Skip Admin's feed for this one key. Only for a key Admin can hold no grant
   * for: Corsac's box-made Fennec link key (`products/corsac/lib/api/fennec-link.ts`).
   * The product's own switch still applies.
   */
  skipFeed?: boolean;
}

/**
 * Why the key minted by `createdBy` must be refused, or null when its creator
 * may still use the product. Call it on every key authentication, after the key
 * store accepted the key and before any scope check, so a refused key is a 401
 * and never a 403.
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
 * The 401 `detail` for a creator refusal, worded once for the suite. `product`
 * is the name a person reads ("Pampas", "Corsac", "Fennec"); `mintWhere` is
 * where a replacement key is minted, "Settings, API keys" by default. No detail
 * ever echoes the presented token.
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

