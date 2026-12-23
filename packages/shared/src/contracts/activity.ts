/**
 * `activity.read`: Admin reads a product's own log a page at a time, on its own loop. The table is the
 * queue, so no outbox is needed.
 * An entry carries ids and the product's action key only: no before and after, no name, no address.
 */

import { z } from "zod";
import type { AppId } from "./events.ts";

/**
 * The products that answer. A product with no route must not be listed: it answers its sign-in page, not
 * "nothing".
 */
export const ACTIVITY_PRODUCTS = [
  "recall", "fennec", "corsac", "pampas", "cape", "communications", "library",
  "growth",
  "sechura",
] as const satisfies readonly AppId[];

/** The most entries one answer carries. */
export const ACTIVITY_PAGE_MAX = 200;

/**
 * `person` is signed in, `agent` an agent identity, `system` a sweep or webhook; a key, or somebody outside the
 * workspace (a signer, a respondent, a portal partner).
 */
export const ACTIVITY_ACTOR_KINDS = ["person", "agent", "system", "key", "outsider"] as const;
export type ActivityActorKind = (typeof ACTIVITY_ACTOR_KINDS)[number];

const short = z.string().min(1).max(200);

export const activityEntrySchema = z
  .object({
    /** The row's id in the product: unique there, and what makes a second read of it a no-op here. */
    id: short,
    /** When it happened. */
    at: z.string().datetime({ offset: true }),
    /** The product's own key for what happened (`lead.stage_changed`). Never a sentence. */
    action: short,
    actor: z
      .object({
        kind: z.enum(ACTIVITY_ACTOR_KINDS),
        /** The product's own id for the actor (its user id, for a person or an agent), or null when it has none. */
        ref: short.nullable(),
      })
      .strict(),
    /** What it was done to, by kind and the product's own id. */
    subject: z.object({ type: short.nullable(), id: short.nullable() }).strict(),
  })
  .strict();
export type ActivityEntry = z.infer<typeof activityEntrySchema>;

export const activityPageSchema = z
  .object({
    v: z.literal(1),
    app: z.string().min(1).max(40),
    /** Oldest first. */
    entries: z.array(activityEntrySchema).max(ACTIVITY_PAGE_MAX),
    /** The position after the last entry here, to pass as `after` next time; the position asked from when there are none. */
    next: z.string().max(400).nullable(),
  })
  .strict();
export type ActivityPage = z.infer<typeof activityPageSchema>;

/** What a product's reader answers: its entries after a position, oldest first, and the position after them. */
export interface ActivityRead {
  entries: ActivityEntry[];
  next: string | null;
}

export interface ActivityOptions {
  app: AppId;
  /**
   * The log after `after` (null: from its first row), oldest first, at most `limit` rows. `after` is what this
   * reader returned as `next`; it is the product's to refuse.
   */
  read: (after: string | null, limit: number) => Promise<ActivityRead>;
}

/** One page of a product's log, as Admin takes it. */
export async function activityPage(options: ActivityOptions, after: string | null, limit: number): Promise<ActivityPage> {
  const page = await options.read(after, limit);
  return { v: 1, app: options.app, entries: page.entries.slice(0, limit), next: page.next ?? after };
}
