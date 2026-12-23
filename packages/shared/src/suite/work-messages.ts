/**
 * What the apps say to Work (Sechura) and hear from it.
 * - Every question names the person looking, and Sechura answers as that person: a board they may not add to is
 * not offered, an item they may not open is left out.
 * - `source` is the thing the item was made from, `key` the app's once-key: asking twice makes one.
 * - `workFinished` carries ids and no title: whoever reads it there may not be on the board.
 */
import { z } from "zod/v4";
import { codeShapedId } from "../contracts/events.ts";
import { boundedArray } from "../validation/bounded-array-v4.ts";
import type { SuiteMessage } from "./message.ts";

export const WORK_PLACES_MAX = 200;
export const WORK_ITEMS_MAX = 20;
/** People, and companies as Fennec knows them, one ask may name as the client. */
export const WORK_CLIENTS_MAX = 50;
export const WORK_TITLE_MAX = 300;
export const WORK_DETAILS_MAX = 5_000;

const id = codeShapedId(120);
const email = z.string().trim().toLowerCase().email().max(320);
const webUrl = z.string().max(2000).url().refine((v) => /^https?:\/\//i.test(v), "http_url_expected");
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "date_expected");
const noAccess = z.object({ state: z.literal("no_access") });

export const workItemSchema = z.object({
  id,
  title: z.string().max(500),
  board: z.string().max(200).nullable(),
  /** Its stage, in the board's own word; null when the board has none. */
  stage: z.string().max(200).nullable(),
  done: z.boolean(),
  /** `YYYY-MM-DD`, in Sechura's workspace time zone. */
  due: day.nullable(),
  people: boundedArray(z.string().min(1).max(200), 20),
  /** The item on Sechura's origin. */
  url: webUrl,
});
export type WorkItem = z.infer<typeof workItemSchema>;

const placesAsk = z.object({
  viewerEmail: email,
  /** Whose ask it is, as the asking app holds it, proven or not: it only chooses which board is offered first. */
  client: z.object({ emails: boundedArray(email, WORK_CLIENTS_MAX), companyIds: boundedArray(id, WORK_CLIENTS_MAX) }).strict(),
}).strict();
export type WorkPlacesAsk = z.infer<typeof placesAsk>;
const placesAnswer = z.discriminatedUnion("state", [
  noAccess,
  z.object({
    state: z.literal("found"),
    /** The boards this person may add an item to with a title alone, by name. */
    boards: boundedArray(z.object({ id, name: z.string().min(1).max(200) }), WORK_PLACES_MAX),
    /** The client's own board among them, when there is exactly one. */
    suggested: id.nullable(),
  }),
]);
export type WorkPlaces = z.infer<typeof placesAnswer>;

const makeAsk = z.object({
  viewerEmail: email,
  boardId: id,
  title: z.string().trim().min(1).max(WORK_TITLE_MAX),
  /** What it is about, written on the item as an internal update. */
  details: z.string().trim().max(WORK_DETAILS_MAX),
  /** Whose it is, by address. Kept on the item when they can be given it on that board; said in words on it otherwise. */
  owner: z.object({ email: email.nullable(), name: z.string().trim().min(1).max(200) }).strict().nullable().optional(),
  due: day.nullable().optional(),
  source: z.object({ id, url: webUrl }).strict(),
  key: id,
}).strict();
export type WorkMakeAsk = z.infer<typeof makeAsk>;
const makeAnswer = z.discriminatedUnion("state", [
  noAccess,
  z.object({ state: z.literal("made"), item: workItemSchema }),
  /** The board is gone, closed to this person, or asks for more than a title now. */
  z.object({ state: z.literal("board_gone") }),
]);
export type WorkMade = z.infer<typeof makeAnswer>;

const readAsk = z.object({ viewerEmail: email, ids: boundedArray(id, WORK_ITEMS_MAX, 1) }).strict();
export type WorkReadAsk = z.infer<typeof readAsk>;
const readAnswer = z.discriminatedUnion("state", [
  noAccess,
  z.object({ state: z.literal("found"), items: boundedArray(workItemSchema, WORK_ITEMS_MAX) }),
]);
export type WorkRead = z.infer<typeof readAnswer>;

const finishedAsk = z.object({ sourceId: id, itemId: id, done: z.boolean() }).strict();
const finishedAnswer = z.object({ state: z.enum(["noted", "unknown"]) });

/** The apps an item can come from. */
const from = ["communications", "recall"] as const;

export const workPlaces: SuiteMessage<WorkPlacesAsk, WorkPlaces> = { name: "work.places", from, ask: placesAsk, answer: placesAnswer };
export const workMake: SuiteMessage<WorkMakeAsk, WorkMade> = { name: "work.make", from, changes: true, ask: makeAsk, answer: makeAnswer };
export const workRead: SuiteMessage<WorkReadAsk, WorkRead> = { name: "work.read", from, ask: readAsk, answer: readAnswer };
/** Sechura to the app an item came from: it is finished, or no longer is. */
export const workFinished: SuiteMessage<z.infer<typeof finishedAsk>, z.infer<typeof finishedAnswer>> = {
  name: "work.finished", from: ["sechura"], changes: true, ask: finishedAsk, answer: finishedAnswer,
};
