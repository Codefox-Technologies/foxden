/**
 * What a product has open to people outside, read by Admin and stopped from there. Admin keeps no
 * copy, and a stop runs the product's own way, in its own activity log.
 * Three things never cross this door: the link or token itself (`id` is the product's row, never a capability),
 * the title of something private (`title: null`), and who it was sent to (a count, never addresses).
 */

import { z } from "zod";
import type { AppId } from "./events.ts";

/** The products that open something to people outside and answer for it. */
export const OUTSIDE_SHARE_PRODUCTS = [
  "recall", "library", "corsac", "pampas", "fennec",
  "sechura",
  "growth",
] as const satisfies readonly AppId[];
export type OutsideShareProduct = (typeof OUTSIDE_SHARE_PRODUCTS)[number];

/** The most entries one answer carries, the newest first. `total` says how many there are. */
export const OUTSIDE_SHARES_MAX = 2_000;

/**
 * `room`: outsiders are let into it. `page_link`: one page by a link or an emailed invitation.
 * `signature_request`: not all have signed. `partner_access`: an outsider's own sign-in to the partner portal.
 * `client_portal`: a client's sign-in to their board. `public_page`: a page on the open web.
 */
export const OUTSIDE_SHARE_KINDS = [
  "meeting_link", "room", "page_link", "signature_request", "public_form", "partner_access", "client_door",
  "client_portal", "board_link",
  "public_page",
] as const;
export type OutsideShareKind = (typeof OUTSIDE_SHARE_KINDS)[number];

const at = z.string().datetime({ offset: true });

export const outsideShareSchema = z
  .object({
    /** The product's own id for the thing shared, which `POST` takes back with `kind`. Never the link or its token. */
    id: z.string().min(1).max(200),
    kind: z.enum(OUTSIDE_SHARE_KINDS),
    /** What it is called. Null for something private to its owner: Admin names the kind and nothing more. */
    title: z.string().max(300).nullable(),
    /** The colleague who shared it, by name; null when nobody knows, or they are gone. */
    sharedBy: z.string().max(320).nullable(),
    /** How many named people outside it is for; null when anyone who has the link can open it. */
    people: z.number().int().nonnegative().nullable(),
    /** Since when; null when the product never kept it. */
    since: at.nullable(),
    /** When it closes by itself; null when it stays open until somebody stops it. */
    until: at.nullable(),
    /** When somebody outside last opened it. Null: never. Left out: this product does not know. */
    lastOpenedAt: at.nullable().optional(),
    /** The page in the product where a person who may see it manages it: a path, never the outside link. */
    manage: z.string().regex(/^\/(?!\/)/).max(500).nullable(),
  })
  .strict();
export type OutsideShare = z.infer<typeof outsideShareSchema>;

export const outsideSharesAnswerSchema = z
  .object({
    v: z.literal(1),
    app: z.string().min(1).max(40),
    entries: z.array(outsideShareSchema).max(OUTSIDE_SHARES_MAX),
    /** How many there are; more than `entries` when the list is longer than one answer. */
    total: z.number().int().nonnegative(),
  })
  .strict();
export type OutsideSharesAnswer = z.infer<typeof outsideSharesAnswerSchema>;

/** What a product's reader gives: at most `limit` entries, the newest first, and how many there are. */
export type OutsideSharesRead = Pick<OutsideSharesAnswer, "entries" | "total">;

/** One stop. `by` is the Owner who pressed it, for the product's activity log: their address as Admin knows it. */
export const outsideShareStopSchema = z
  .object({
    v: z.literal(1),
    app: z.string().min(1).max(40),
    kind: z.enum(OUTSIDE_SHARE_KINDS),
    id: z.string().min(1).max(200),
    by: z.object({ email: z.string().email().max(320).toLowerCase(), name: z.string().max(320).nullable() }).strict(),
  })
  .strict();
export type OutsideShareStop = z.infer<typeof outsideShareStopSchema>;

/**
 * `already`: it was not open (stopped before, expired, or gone), so a second press or a retry changes nothing.
 * `refused`: the product will not stop this kind this way.
 */
export const outsideShareStoppedSchema = z.object({ v: z.literal(1), outcome: z.enum(["stopped", "already", "refused"]) }).strict();
export type OutsideShareOutcome = z.infer<typeof outsideShareStoppedSchema>["outcome"];

export interface OutsideSharesOptions {
  read: (limit: number) => Promise<OutsideSharesRead>;
  /** Stop one thing the product's own way, and write it in the product's activity log as `by`'s act. */
  stop: (stop: OutsideShareStop) => Promise<OutsideShareOutcome>;
}

export async function outsideSharesAnswer(options: { app: AppId; read: OutsideSharesOptions["read"] }): Promise<OutsideSharesAnswer> {
  const { entries, total } = await options.read(OUTSIDE_SHARES_MAX);
  return { v: 1, app: options.app, entries, total };
}
