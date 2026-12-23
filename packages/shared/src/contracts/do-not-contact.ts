/**
 * `do_not_contact.read`: a look, not an authority. Each product's own list is the only thing its senders
 * obey, and Admin keeps no copy, so an address erased in a product is gone here too.
 * No pages: a position in a list kept by address would be an address in a URL. An answer carries addresses: never
 * log one, and never put an address in a query.
 */

import { z } from "zod";
import type { AppId } from "./events.ts";

/** The products that keep refusals and answer for them. */
export const DO_NOT_CONTACT_PRODUCTS = [
  "fennec", "cape",
  "growth",
] as const satisfies readonly AppId[];
export type DoNotContactProduct = (typeof DO_NOT_CONTACT_PRODUCTS)[number];

/**
 * Those in force first; `total` says how many there are. Admin holds every product's answer at once in a 288 MB
 * heap: three of these take under 100 MB, measured.
 */
export const DO_NOT_CONTACT_MAX = 20_000;

/**
 * `email.marketing` is a mailing to a list, `email.direct` one written to that person. `phone.sales` is a no to
 * sales calls alone; `phone` is every call.
 */
export const CONTACT_CHANNELS = ["email.marketing", "email.direct", "phone", "phone.sales", "whatsapp"] as const;
export type ContactChannel = (typeof CONTACT_CHANNELS)[number];

/**
 * `asked`: the person said so. `read_by_ai`: AI read their reply as a no. `unverified`: a message asked to stop
 * and nobody confirmed it was theirs. `vendor`: a data provider flagged it. `registry`: a public do-not-call
 * registry. `colleague`: somebody here added it. `unknown` is a refusal all the same.
 */
export const REFUSAL_REASONS = ["asked", "read_by_ai", "unverified", "complained", "bounced", "vendor", "registry", "import", "colleague", "unknown"] as const;
export type RefusalReason = (typeof REFUSAL_REASONS)[number];

/** Whom it covers. Anything but `company` is a no to that part only, and must never be read as a no to everybody. */
export const REFUSAL_SCOPES = ["company", "workspace", "client", "campaign", "sequence"] as const;

/**
 * What is not in `entries`, by count. `erased`: noes of erased people, kept as codes that can be looked up, not
 * listed. `topics`: unsubscribes from one mailing topic. `no_address`: people marked with no number or email.
 * `companies`: whole companies left out because they asked.
 */
export const UNLISTED_KINDS = ["erased", "topics", "no_address", "companies"] as const;
export type UnlistedKind = (typeof UNLISTED_KINDS)[number];

const at = z.string().datetime({ offset: true });

export const refusalSchema = z
  .object({
    channels: z.array(z.enum(CONTACT_CHANNELS)).min(1),
    /** A lower-case email address, or a number in E.164. A no to WhatsApp may be known only by the person's email. */
    address: z.string().min(1).max(1000),
    scope: z.object({ kind: z.enum(REFUSAL_SCOPES), name: z.string().max(300).nullable() }).strict(),
    // A reason this Admin does not know is still a refusal; a scope or a channel it does not know is not guessed at.
    reason: z.enum(REFUSAL_REASONS).catch("unknown"),
    /** The product this one took it from (its id), or null when it began here. */
    from: z.string().max(40).nullable(),
    /** The colleague who recorded it, by name; null for the person's own act or when nobody knows. */
    recordedBy: z.string().max(320).nullable(),
    /** Since when; null when the product never kept it. */
    at: at.nullable(),
    expiresAt: at.nullable(),
    /** When the product allowed contact again. Null: in force. */
    liftedAt: at.nullable(),
  })
  .strict();
export type Refusal = z.infer<typeof refusalSchema>;

export const doNotContactAnswerSchema = z
  .object({
    v: z.literal(1),
    app: z.string().min(1).max(40),
    entries: z.array(refusalSchema).max(DO_NOT_CONTACT_MAX),
    /** How many there are; more than `entries` when the list is longer than one answer. */
    total: z.number().int().nonnegative(),
    unlisted: z.array(z.object({ kind: z.enum(UNLISTED_KINDS), count: z.number().int().nonnegative() }).strict()),
  })
  .strict();
export type DoNotContactAnswer = z.infer<typeof doNotContactAnswerSchema>;

/** What a product's reader gives: at most `limit` entries, those in force first. */
export type DoNotContactRead = Pick<DoNotContactAnswer, "entries" | "total" | "unlisted">;

/** A product's list, as Admin takes it. */
export async function doNotContactAnswer(app: AppId, read: (limit: number) => Promise<DoNotContactRead>): Promise<DoNotContactAnswer> {
  const { entries, total, unlisted } = await read(DO_NOT_CONTACT_MAX);
  return { v: 1, app, entries, total, unlisted };
}
