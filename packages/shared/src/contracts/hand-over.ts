/**
 * What one person holds in a product, as counts, and passing it to a colleague.
 * - Counts only: no title, name or address crosses this door, so an Owner sees nothing they could not open. A
 * private item is counted and stays with its author.
 * - Nobody outside is told: a mover sends no mail or invitation. Where passing a thing on would, it is left and
 * said.
 * - Asking twice is safe: a second hand-over finds less, or nothing.
 */

import { z } from "zod/v4";
import type { AppId } from "./events.ts";

/** A product not named here holds nothing in one person's name that Admin can pass on. */
export const HAND_OVER_PRODUCTS = [
  "fennec", "recall", "corsac", "cape", "communications",
  "sechura",
] as const satisfies readonly AppId[];
export type HandOverProduct = (typeof HAND_OVER_PRODUCTS)[number];

/** What a person can hold. A product answers the kinds it has; Admin has the words for each. */
export const HOLDING_KINDS = ["deals", "leads", "tasks", "booking_links", "meetings", "documents", "callbacks", "conversations"] as const;
export type HoldingKind = (typeof HOLDING_KINDS)[number];

/**
 * `guests_would_be_told`: moving it would send something to somebody outside. `needs_manager`: moved only in the
 * name of a manager, and `by` was not one. `not_moved_here`: it is passed on in the product itself.
 */
export const LEFT_REASONS = ["guests_would_be_told", "needs_manager", "not_moved_here"] as const;
export type LeftReason = (typeof LEFT_REASONS)[number];


const count = z.number().int().nonnegative();

/**
 * `kept`: Admin removed them and the product kept them on, as the last person who can manage it. `unknown`: nobody
 * here has that id.
 */
export const PERSON_STATES = ["on", "off", "kept", "unknown"] as const;

export const holdingsAnswerSchema = z
  .object({
    v: z.literal(1),
    app: z.string().min(1).max(40),
    person: z.enum(PERSON_STATES),
    holdings: z.array(
      z
        .object({
          kind: z.enum(HOLDING_KINDS),
          /** Everything of this kind the person holds, private ones included. */
          count,
          /** How many of `count` are private to them: counted, never moved. */
          private: count,
          /** Null when a hand-over moves this kind; otherwise why it is left. */
          left: z.enum(LEFT_REASONS).nullable(),
        })
        .strict(),
    ),
  })
  .strict();
export type HoldingsAnswer = z.infer<typeof holdingsAnswerSchema>;

export const handOverAnswerSchema = z
  .object({
    v: z.literal(1),
    app: z.string().min(1).max(40),
    moved: z.array(
      z
        .object({
          kind: z.enum(HOLDING_KINDS),
          moved: count,
          /** Private ones, which stayed with their author. */
          private: count,
          /** Others that stayed, and why: `reason` when the whole kind is left, or the product refused these ones. */
          left: count,
          reason: z.enum(LEFT_REASONS).nullable(),
        })
        .strict(),
    ),
  })
  .strict();
export type HandOverAnswer = z.infer<typeof handOverAnswerSchema>;

/**
 * `unknown_receiver`: nobody here has that id, or they are switched off, or they are the same person. Nothing was
 * moved.
 */
export const HAND_OVER_ERRORS = ["unknown_person", "unknown_receiver"] as const;
export type HandOverError = (typeof HAND_OVER_ERRORS)[number];

export const HAND_OVER_ERROR_STATUS: Record<HandOverError, 404 | 409> = {
  unknown_person: 404,
  unknown_receiver: 409,
};

/** What a product's reader gives for one person: null when nobody here has that id. */
export type Holdings = Pick<HoldingsAnswer, "person" | "holdings">;

export interface HandOverDeps {
  app: AppId;
  holdings: (person: string) => Promise<Holdings | null>;
  /** Move what can be moved. Called only once `person` is known here; answers an error from the closed list to refuse. */
  handOver: (input: { person: string; to: string; by: string | null }) => Promise<HandOverAnswer["moved"] | { error: "unknown_receiver" }>;
}

/** What one person holds here. */
export async function holdingsAnswer(deps: HandOverDeps, person: string): Promise<HoldingsAnswer | { error: HandOverError }> {
  const held = await deps.holdings(person);
  return held ? { v: 1, app: deps.app, ...held } : { error: "unknown_person" };
}

export async function handOverAnswer(deps: HandOverDeps, ask: { person: string; to: string; by: string | null }): Promise<HandOverAnswer | { error: HandOverError }> {
  if (!(await deps.holdings(ask.person))) return { error: "unknown_person" };
  if (ask.to === ask.person) return { error: "unknown_receiver" };
  const moved = await deps.handOver({ person: ask.person, to: ask.to, by: ask.by });
  return "error" in moved ? moved : { v: 1, app: deps.app, moved };
}
