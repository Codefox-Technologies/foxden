/**
 * Library → Arctic (Library's brain, H3 "calls arrive"): the other direction of the
 * pair that carries Arctic's calls to Library (`meeting.enhanced` and `meeting.deleted`; `meeting.file`). One contract with two owners, imported at both ends.
 *
 * - **Which calls Library asks for** (`library.calls`) is Library's admin's choice, and only theirs: `shared`, the
 *   calls shared with the whole organisation (what Arctic sent before this message existed, and what it sends while
 *   it never had one), or `matched`, every call with someone from outside on it, so that Library can file the ones
 *   whose people belong to a company in Fennec, shared with the organisation or not. Arctic keeps the newest choice
 *   per organisation (`setAt`) and sends only what it says.
 * - **Loading past calls** (`library.load`): Arctic queues, on its usual outbox lane, the calls with notes that the
 *   choice covers, oldest first, a page at a time after a cursor, and answers how many it queued and where it got to;
 *   with `dryRun` it queues nothing and answers how many it would send. Arctic keeps no state for a load: Library
 *   holds the cursor, so a load survives either side restarting. A dry run also answers who from outside was on the
 *   calls it would send (`people`, H3b: each distinct set of outside addresses once, with how many calls have it), so
 *   Library can ask Fennec how many have a company with no space before a person loads them. Only the addresses a
 *   load would send Library anyway, and only to the Library it is paired with; an older Arctic leaves it out.
 * - **Where a call was filed** ({@link libraryCallReceiptSchema}): Library's answer to a `meeting.enhanced` names the
 *   pages the call's notes are on now, so Arctic's meeting can link them ("Open in Vulpes"). Ids only; Arctic builds
 *   the addresses from its own Library origin, and Library decides who may open them when a person clicks.
 * - **Signed** with the pair's one secret (`LIBRARY_ARCTIC_SECRET`), through the suite door (`../suite/door.ts`). A replayed load
 *   page only queues calls Library already dedupes; a replayed choice is older than the one Arctic holds.
 */

import { z } from "zod/v4";
import { codeShapedId } from "./events.ts";

/** Which calls Library asks Arctic for. Absent (never told) is `shared`. */
export const LIBRARY_CALL_CHOICES = ["shared", "matched"] as const;
export type LibraryCallChoice = (typeof LIBRARY_CALL_CHOICES)[number];

/** The most calls one load page queues. */
export const LIBRARY_LOAD_PAGE_MAX = 100;

/** A dry run's `people` (H3b): the most calls it looks at, the most distinct sets it answers, the most addresses in one. */
export const LIBRARY_LOAD_PEOPLE_CALLS = 500;
export const LIBRARY_LOAD_PEOPLE_SETS = 50;
export const LIBRARY_LOAD_PEOPLE_EMAILS = 100;

const envelope = {
  orgId: z.string().min(1).max(120),
  calls: z.enum(LIBRARY_CALL_CHOICES),
  /** When Library's admin last changed the choice: Arctic keeps the newest it has been told. */
  setAt: z.string().datetime(),
};

export const libraryCallsMessageSchema = z.object({ type: z.literal("library.calls"), ...envelope }).strict();

export const libraryLoadMessageSchema = z
  .object({
    type: z.literal("library.load"),
    ...envelope,
    /** Only calls that started on or after this day (YYYY-MM-DD); null for every one. */
    since: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable(),
    /** Where the last page ended (the previous answer's `cursor`); null from the start. */
    after: z.string().max(200).nullable(),
    limit: z.number().int().min(1).max(LIBRARY_LOAD_PAGE_MAX),
    /** Count only: queue nothing. */
    dryRun: z.boolean(),
  })
  .strict();

export const libraryArcticMessageSchema = z.discriminatedUnion("type", [libraryCallsMessageSchema, libraryLoadMessageSchema]);
export type LibraryArcticMessage = z.infer<typeof libraryArcticMessageSchema>;

/** Arctic's answer to `library.calls`: the choice it now holds. */
export const arcticCallsAnswerSchema = z.object({ calls: z.enum(LIBRARY_CALL_CHOICES) });

/** Arctic's answer to `library.load`: how many there are from `after` on (a dry run), or what it queued and where it stopped. */
export const arcticLoadAnswerSchema = z.object({
  /** The choice Arctic holds now: the message's, unless it already held a newer one. The page follows it. */
  calls: z.enum(LIBRARY_CALL_CHOICES),
  /** Calls the choice covers from the cursor on, this page included. */
  count: z.number().int().min(0),
  queued: z.number().int().min(0),
  cursor: z.string().max(200).nullable(),
  done: z.boolean(),
  /**
   * A dry run only (H3b), from the oldest of the calls it counts: each distinct set of outside addresses on them once,
   * with how many of those calls have it. Absent from an older Arctic, and from a page that queues. Arctic keeps only
   * addresses `exportableEmail` (./events.ts) takes, as a live push does; the reader drops any other itself and never
   * fails the count's answer for one, and a `people` it cannot read at all reads as `null` (said, not guessed).
   */
  people: z
    .array(z.object({ emails: z.array(z.string().max(1000)).max(LIBRARY_LOAD_PEOPLE_EMAILS), calls: z.number().int().min(1) }))
    .max(LIBRARY_LOAD_PEOPLE_SETS)
    .nullable()
    .optional()
    .catch(null),
  /** How many of the counted calls `people` says all of (a call with nobody from outside on it has no set). */
  looked: z.number().int().min(0).nullable().optional().catch(null),
});
export type ArcticLoadAnswer = z.infer<typeof arcticLoadAnswerSchema>;

/** On Library's origin: a page. */
export function libraryPagePath(pageId: string): string {
  return `/p/${encodeURIComponent(pageId)}`;
}

/** The most pages one receipt names: a call is filed once in each of its companies' spaces. */
export const LIBRARY_FILED_MAX = 5;

/** One page a call's notes are on, and the Fennec company whose client space holds it (null: no company's). */
export const libraryFiledPageSchema = z.object({ pageId: codeShapedId(120), companyId: codeShapedId(120).nullable() });
export type LibraryFiledPage = z.infer<typeof libraryFiledPageSchema>;

/**
 * Library's answer to a `meeting.enhanced` on it: what became of the push (`taken`,
 * `duplicate`, `stale`, `ignored`, `forgotten`), and `filed`, the pages the call's notes are on at that moment, a
 * company's space first. Filing is a job that runs after the answer, so the first answer for a call is `taken`
 * with nothing filed yet; the same push again (answered `duplicate`) names the page once it exists, which is how
 * Arctic learns it. Present and empty: nothing is filed now. Absent: a Library from before the field, which says
 * nothing either way. A `filed` it cannot read reads as absent, never as a failed push.
 */
export const libraryCallReceiptSchema = z.object({
  outcome: z.string().max(40),
  filed: z.array(libraryFiledPageSchema).max(LIBRARY_FILED_MAX).optional().catch(undefined),
});

