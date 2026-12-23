import { z } from "zod/v4";
import { codeShapedId } from "./events.ts";

/**
 * Growth and Cape: an outreach sequence's call step puts the person on a call list in Cape, and Cape's admission
 * decides every dial (Growth's outreach, DESIGN 8.2).
 *
 * - **The call list** (`call_list.put`): `add` puts a person on the Growth-fed list of a
 *   sequence's call step (Cape makes the list the first time, purpose `sales`), by Growth's reference for the person's
 *   enrolment, with their Fennec contact id, their name and company, and the note the caller reads. Never a number: Cape
 *   reads the person's numbers from Fennec itself. Cape answers the lead it keeps, or its own refusal in its own words
 *   (no number in Fennec, a number Cape may not call), which Growth shows on the person's step. `remove` takes the row
 *   off by the same reference (a stop, or the sequence moving on); twice changes nothing.
 * - **Still in?** (`enrolment.active`): before each dial from a Growth list, Cape asks whether the
 *   enrolment is still active, and refuses the dial when Growth says it is not or does not answer (fail closed).
 *
 * - **The calls** (`call.facts`): Growth asks about calls Cape made from its rows,
 *   each by Cape's call id and the row's reference, and Cape answers only for a call it made from a row Growth fed under
 *   that reference: how long it was, and the caller's wrap-up note as the person named (`viewerEmail`) may read it in
 *   Cape (a call they may open there), else whether a note exists. Growth asks for the length once, as itself
 *   (`viewerEmail` null), when the wrap-up reaches it, and keeps it for its figures; it asks for the note each time a
 *   person opens a page that shows it, and never keeps it. Cape's own rules (who may open a call, its notes' retention)
 *   therefore decide every reading of the note.
 *
 * With one secret per pair, `GROWTH_CAPE_SECRET`, through the suite door (`../suite/door.ts`).
 * What came of a
 * call reaches Growth as the suite event `cape.call.wrapped`. Its length and its note do not ride that event: the note
 * is a caller's free text about a person, which the feed never carries, and the event's payload is strict at every
 * reader already deployed (Admin's router and Growth refuse a field they do not know), so a new field on it would cost
 * an older reader the outcome itself. Both are asked for over this link instead, which an older Cape answers 404 and an
 * older Growth never asks.
 */

const id = codeShapedId(120);
const ref = z.string().min(1).max(120);

export const growthCallListAddSchema = z.object({
  op: z.literal("add"),
  /** The sequence and its call step: one list each. */
  sequenceId: id,
  stepId: z.string().min(1).max(60),
  /** The list's name as Cape shows it ("Outreach: New site openings, call 1"). */
  listName: z.string().trim().min(1).max(200),
  /** Growth's reference for the person's enrolment: the row's key, and what Cape asks Growth about before a dial. */
  ref,
  fennecContactId: id,
  name: z.string().trim().min(1).max(200),
  company: z.string().max(200).nullable(),
  /** What the caller reads: why now, the email that went, the step's note. */
  note: z.string().max(1000),
});

export const growthCallListRemoveSchema = z.object({
  op: z.literal("remove"),
  ref,
  /** Why, as Growth's stop reason: kept on the row Cape closes. */
  why: z.string().min(1).max(60),
});

export const growthCallListRequestSchema = z.discriminatedUnion("op", [growthCallListAddSchema, growthCallListRemoveSchema]);
export type GrowthCallListRequest = z.infer<typeof growthCallListRequestSchema>;

export const growthCallListResponseSchema = z.discriminatedUnion("ok", [
  z.object({ ok: z.literal(true), listId: id.nullable(), leadId: id.nullable(), replay: z.boolean() }),
  /** Cape's refusal, in words a person reads as they are. */
  z.object({ ok: z.literal(false), reason: z.string().min(1).max(80), words: z.string().min(1).max(500) }),
]);
export type GrowthCallListResponse = z.infer<typeof growthCallListResponseSchema>;

export const capeEnrolmentRequestSchema = z.object({ ref });
export const capeEnrolmentResponseSchema = z.object({ active: z.boolean(), at: z.string().datetime() });
/** The most calls one ask names: a page of a sequence's people. */
export const GROWTH_CALLS_MAX = 50;
/** The longest note Cape answers with. */
export const GROWTH_CALL_NOTE_MAX = 4000;

export const growthCallsRequestSchema = z.object({
  /** The person reading, by the address both products know them by; null: Growth itself, which is never shown a note. */
  viewerEmail: z.string().trim().toLowerCase().email().max(320).nullable(),
  calls: z
    .array(z.object({ callId: id, ref }))
    .min(1)
    .max(GROWTH_CALLS_MAX),
});
export type GrowthCallsRequest = z.infer<typeof growthCallsRequestSchema>;

/**
 * One call as Cape tells it. A call Cape will not speak of (not made from a row Growth fed under that reference, or no
 * such call) is left out of the answer. Read tolerantly (a field a newer Cape adds is dropped, never a refusal).
 */
export const growthCallFactsSchema = z.object({
  callId: id,
  /** Whole seconds from the start to the end; null while the call is open. */
  durationSec: z.number().int().min(0).max(7 * 86_400).nullable(),
  /** The caller's wrap-up note, when the viewer may open the call in Cape and one was written (and not yet cleared). */
  note: z.string().max(GROWTH_CALL_NOTE_MAX).nullable(),
  /** A note exists that this viewer may not read in Cape (never true when `note` is given). */
  noteHidden: z.boolean(),
});
export type GrowthCallFacts = z.infer<typeof growthCallFactsSchema>;

export const growthCallsResponseSchema = z.object({ calls: z.array(growthCallFactsSchema).max(GROWTH_CALLS_MAX) });
export type GrowthCallsResponse = z.infer<typeof growthCallsResponseSchema>;
