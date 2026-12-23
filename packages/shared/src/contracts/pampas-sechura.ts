import { z } from "zod/v4";
import { boundedArray } from "../validation/bounded-array-v4.ts";
import { codeShapedId, fileRefSchema } from "./events.ts";

/**
 * Pampas and Sechura: a Pampas form can make a record on a Sechura board, so Pampas is the one place for anything a
 * stranger fills in, and a board shows the forms that feed it.
 *
 * Every request that reads or writes for a person names them (`viewerEmail`), inside the signed body, and the product
 * that owns what is asked for decides. Somebody with no place there is answered `no_access` before anything else is
 * looked at. A board the person cannot add records to is answered `gone`, exactly as a board that does not exist: Pampas
 * is never a way to learn which boards there are.
 *
 * On Sechura's origin:
 * - **The boards** (`board.list`): the boards the person may add records to, for the destination's picker.
 * - **One board** (`board.read`): its name and the fields a form may fill, as that person may fill them, for
 *   matching questions to fields. `blocked` names required fields no form can fill: such a board takes no form.
 * - **A record** (`record.make`): one response becomes one record, made as the person who connected the board
 *   (their access is checked again on every response, so the form stops making records the day they can no longer
 *   add one). Sechura keeps one record per (`destinationId`, `responseId`): a retry answers the record made before.
 *   Files ride as {@link fileRefSchema}s that Sechura fetches from Pampas (`fetchFile`), never as bytes in the body.
 * - **A note** (`record.note`): the response was edited or deleted in Pampas afterwards. Sechura writes
 *   its own words on the record and changes nothing else; the record is the team's work by then.
 *
 * On Pampas's origin:
 * - **The forms of a board** (`board_form.list`): the forms whose responses become records on it.
 * - **Make a form** (`board_form.make`): a draft form with one question per field Sechura names, already set to
 *   make records on the board. The person finishes and publishes it in Pampas.
 * - **A response's file** (`SECHURA_FILE_PATH`): `serveSuiteFile`, to Sechura alone.
 *
 * With one secret per pair, `PAMPAS_SECHURA_SECRET`, through the suite door (`../suite/door.ts`). Each side finds the other by its origin (`SECHURA_ORIGIN`, `PAMPAS_ORIGIN`). Nothing is asked, made or
 * shown while the secret is unset. Golden examples both products test against: `./fixtures/pampas-sechura.json`.
 */

/** On Pampas's origin, followed by the file's id: a `FileRef.href` Sechura fetches. */
export const SECHURA_FILE_PATH = "/api/integrations/sechura/files";

export const PAMPAS_SECHURA_VERSION = 1 as const;
/** A picker's worth of boards, a board's fields, a field's options, a board's forms. */
export const PAMPAS_SECHURA_MAX_BOARDS = 200;
export const PAMPAS_SECHURA_MAX_FIELDS = 100;
export const PAMPAS_SECHURA_MAX_CHOICES = 100;
export const PAMPAS_SECHURA_MAX_FORMS = 50;
/** One response's files, and its answers that no field takes. */
export const PAMPAS_SECHURA_MAX_FILES = 20;
export const PAMPAS_SECHURA_MAX_EXTRAS = 60;
/** The kinds of board field a form's answer can fill. A field of any other kind is not offered. */
export const PAMPAS_SECHURA_FIELD_TYPES = [
  "text", "long_text", "email", "phone", "url", "number", "rating", "status", "select", "multi_select", "tags", "checkbox", "date", "file",
] as const;
export type PampasSechuraFieldType = (typeof PAMPAS_SECHURA_FIELD_TYPES)[number];

const id = codeShapedId(120);
const email = z.string().trim().toLowerCase().email().max(320);
const fieldKey = z.string().regex(/^[a-z][a-z0-9_]{0,62}$/, "field_key_expected");
/** A link to the other product. Only ever http(s): it is drawn as a link. The caller checks the origin. */
const webUrl = z.string().max(2000).url().refine((v) => /^https?:\/\//i.test(v), "http_url_expected");

/** The person has no place in the product that was asked. Said before anything else is looked at. */
const noAccess = z.object({ state: z.literal("no_access") });

export const pampasBoardsRequestSchema = z.object({ viewerEmail: email });

export const pampasBoardSchema = z.object({ id, name: z.string().min(1).max(200) });
export type PampasBoard = z.infer<typeof pampasBoardSchema>;

export const pampasBoardsResponseSchema = z.discriminatedUnion("state", [
  noAccess,
  z.object({ state: z.literal("found"), boards: boundedArray(pampasBoardSchema, PAMPAS_SECHURA_MAX_BOARDS) }),
]);
export type PampasBoardsResponse = z.infer<typeof pampasBoardsResponseSchema>;

export const pampasBoardRequestSchema = z.object({ viewerEmail: email, boardId: id });

export const pampasBoardFieldSchema = z.object({
  key: fieldKey,
  name: z.string().min(1).max(200),
  type: z.enum(PAMPAS_SECHURA_FIELD_TYPES),
  /** The board refuses a record without it. */
  required: z.boolean(),
  /** A choice field's options, by the words a person reads (a status field's are its stages). */
  choices: boundedArray(z.string().min(1).max(200), PAMPAS_SECHURA_MAX_CHOICES).optional(),
});
export type PampasBoardField = z.infer<typeof pampasBoardFieldSchema>;

export const pampasBoardResponseSchema = z.discriminatedUnion("state", [
  noAccess,
  /** No such board, an archived one, or one this person cannot add records to: one answer for all three. */
  z.object({ state: z.literal("gone") }),
  z.object({
    state: z.literal("found"),
    board: pampasBoardSchema.extend({ url: webUrl }),
    fields: boundedArray(pampasBoardFieldSchema, PAMPAS_SECHURA_MAX_FIELDS),
    /** Required fields no form can fill (a person, a link to another record), by name. Not empty: no form can feed the board. */
    blocked: boundedArray(z.string().min(1).max(200), PAMPAS_SECHURA_MAX_FIELDS),
  }),
]);
export type PampasBoardResponse = z.infer<typeof pampasBoardResponseSchema>;

/** One answer as it is sent: words, a number, a yes or no, or the words of each option ticked. */
const answerValue = z.union([z.string().max(20_000), z.number().finite(), z.boolean(), boundedArray(z.string().max(200), PAMPAS_SECHURA_MAX_CHOICES)]);

export const pampasRecordRequestSchema = z.object({
  v: z.literal(PAMPAS_SECHURA_VERSION),
  /** With `responseId`, the one record this is: the same on every retry and replay. */
  destinationId: id,
  responseId: id,
  /** Who connected the board. The record is made as them, if they may still add one. */
  viewerEmail: email,
  boardId: id,
  title: z.string().trim().min(1).max(500),
  /** Board field key to the answer matched to it. */
  values: z.record(fieldKey, answerValue),
  /** Answers no field takes, kept on the record as words. */
  extras: boundedArray(z.object({ label: z.string().max(300), text: z.string().max(4000) }), PAMPAS_SECHURA_MAX_EXTRAS),
  /** The response's files; `fieldKey` when its question is matched to a file field, else the file goes on the record. */
  files: boundedArray(z.object({ fieldKey: fieldKey.nullable(), ref: fileRefSchema }), PAMPAS_SECHURA_MAX_FILES),
  form: z.object({ id, name: z.string().min(1).max(200) }),
  /** The response in Pampas, for the way back. */
  responseUrl: webUrl,
  submittedAt: z.string().datetime(),
});
export type PampasRecordRequest = z.infer<typeof pampasRecordRequestSchema>;

export const pampasRecordResponseSchema = z.object({
  /** `exists`: this response made its record before; nothing was made now. */
  state: z.enum(["created", "exists"]),
  recordId: id,
  /** The record on Sechura's origin. */
  url: webUrl,
  /** Files left out for good (a kind Sechura does not keep, or gone from Pampas). */
  filesSkipped: z.number().int().min(0).max(PAMPAS_SECHURA_MAX_FILES),
});
export type PampasRecordResponse = z.infer<typeof pampasRecordResponseSchema>;

/**
 * Why Sechura made no record, as a code Pampas puts in words. `no_access` (403): the person who connected the board
 * has no place in Sechura now. `board_gone` (410): no such board, or they can no longer add records to it. `required`
 * (422): the board requires a field this response has no usable answer for. `invalid` (422): the board refused the
 * record for another reason of its own. `files_pending` (503): the record is made and a file did not arrive; ask again.
 */
export const pampasRecordRefusalSchema = z.object({ error: z.enum(["no_access", "board_gone", "required", "invalid", "files_pending"]) });
export type PampasRecordRefusal = z.infer<typeof pampasRecordRefusalSchema>;

export const pampasRecordNoteRequestSchema = z.object({
  v: z.literal(PAMPAS_SECHURA_VERSION),
  destinationId: id,
  responseId: id,
  /** `deleted` is also the signal that the person's data was removed in Pampas. */
  kind: z.enum(["edited", "deleted"]),
  /** The delivery this note is: the same on a retry, so it is written once. */
  ref: id,
  /** The response in Pampas, for an edit; a deleted response has none. */
  responseUrl: webUrl.nullable(),
});
export type PampasRecordNoteRequest = z.infer<typeof pampasRecordNoteRequestSchema>;

/** `unknown`: this response never made a record here, or the record is gone. */
export const pampasRecordNoteResponseSchema = z.object({ state: z.enum(["noted", "unknown"]) });
export type PampasRecordNoteResponse = z.infer<typeof pampasRecordNoteResponseSchema>;

export const sechuraFormsRequestSchema = z.object({ viewerEmail: email, boardId: id });

export const sechuraFormSchema = z.object({
  id,
  name: z.string().min(1).max(200),
  /** Published, with the destination on: responses are becoming records now. */
  live: z.boolean(),
  /** The form in Pampas. */
  url: webUrl,
});
export type SechuraForm = z.infer<typeof sechuraFormSchema>;

export const sechuraFormsResponseSchema = z.discriminatedUnion("state", [
  noAccess,
  z.object({ state: z.literal("found"), forms: boundedArray(sechuraFormSchema, PAMPAS_SECHURA_MAX_FORMS) }),
]);
export type SechuraFormsResponse = z.infer<typeof sechuraFormsResponseSchema>;

export const sechuraMakeFormRequestSchema = z.object({
  v: z.literal(PAMPAS_SECHURA_VERSION),
  /** Who asked, in Sechura, where they may add records to the board. The form is theirs in Pampas. */
  viewerEmail: email,
  board: pampasBoardSchema,
  /** The fields to ask, in the board's order. */
  fields: boundedArray(pampasBoardFieldSchema, PAMPAS_SECHURA_MAX_FIELDS),
});
export type SechuraMakeFormRequest = z.infer<typeof sechuraMakeFormRequestSchema>;

export const sechuraMakeFormResponseSchema = z.discriminatedUnion("state", [
  noAccess,
  /** A draft, not published: `url` is its builder in Pampas. */
  z.object({ state: z.literal("made"), formId: id, url: webUrl }),
]);
export type SechuraMakeFormResponse = z.infer<typeof sechuraMakeFormResponseSchema>;
