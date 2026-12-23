import { boundedArray } from "../validation/bounded-array-v4.ts";
/**
 * Cape asks Fennec who is on a number (stage 9): the ringing card's name, the calls list's name, and Fennec's
 * do-not-call flag. One secret per pair, `CAPE_FENNEC_SECRET`.
 */

import { z } from "zod/v4";
import { codeShapedId, refusedClientSchema } from "./events.ts";

/** A switchboard number can match a whole company; past five, a picker stops helping. */
export const CONTACT_LOOKUP_MAX_MATCHES = 5;

export const contactLookupRequestSchema = z.object({
  e164: z.string().regex(/^\+[1-9]\d{6,14}$/, "e164_expected"),
});

export const contactRecordSchema = z.object({
  kind: z.enum(["deal", "lead", "contact"]),
  id: codeShapedId(120),
  label: z.string().min(1).max(60),
  stage: z.string().max(200).nullable(),
  ownerName: z.string().max(200).nullable(),
});

export type ContactRecord = z.infer<typeof contactRecordSchema>;

export const contactMatchSchema = z.object({
  contactId: codeShapedId(120),
  name: z.string().min(1).max(200),
  company: z.string().max(300).nullable(),
  /**
   * The company's id in Fennec (null: the contact has none), so a caller can open its client space in Library
   * (`libraryClientSpacePath`). Optional: a Fennec before it was added sends none, and an older Cape reading a newer
   * Fennec drops it (this object is not strict), so the contract version does not change.
   */
  companyId: codeShapedId(120).nullable().optional(),
  /** The contact on Fennec's origin. The caller checks the origin before it renders a link. */
  url: z.string().max(2000),
  ownerEmail: z.string().email().max(320).nullable(),
  doNotCall: z.boolean(),
  /**
   * Where the person stands: the record whose page Cape opens on an inbound call, its open
   * opportunity, else its lead, else the contact; the kind's word, the stage's label and the owner's name as that
   * Fennec says them. Cape builds the link from its own Fennec origin and `kind`/`id`, never from a URL in here.
   * Optional (an older Fennec sends none), and a record this Cape cannot read is dropped, never the whole answer:
   * the do-not-call flag beside it gates a dial.
   */
  record: contactRecordSchema.nullable().optional().catch(null),
});

export type ContactMatch = z.infer<typeof contactMatchSchema>;

export const contactLookupResponseSchema = z.object({
  matches: boundedArray(contactMatchSchema, CONTACT_LOOKUP_MAX_MATCHES),
  /**
   * Fennec's do-not-call for the number itself: true when anyone holding it is marked, the people past
   * the five above included, or when the number is on Fennec's own list of refused numbers. Optional: a Fennec before
   * it was added sends none, and an older Cape drops it and reads the matches' flags as it always did.
   */
  doNotCall: z.boolean().optional(),
  /**
   * Cape's clients this number's holders refused, by id: a no to those clients and nobody else, so never part of
   * `doNotCall`. Optional: a Fennec before it was added sends none, and has every such no in `doNotCall`.
   */
  refusedClients: boundedArray(codeShapedId(120), 1000).optional(),
});

export const contactNumbersRequestSchema = z.object({ contactId: codeShapedId(120) });
export const contactNumbersResponseSchema = z.object({
  found: z.boolean(),
  doNotCall: z.boolean(),
  numbers: boundedArray(z.object({ e164: z.string().regex(/^\+[1-9]\d{6,14}$/, "e164_expected"), label: z.string().min(1).max(40) }), 3),
});
export type ContactNumbersResponse = z.infer<typeof contactNumbersResponseSchema>;

/** A link back to the other product. Only ever http(s): it is drawn as a link. */
const webUrl = z.string().max(2000).url().refine((v) => /^https?:\/\//i.test(v), "http_url_expected");
const staffEmail = z.string().trim().toLowerCase().email().max(320);

export const capeLeadRequestSchema = z.object({
  /** Cape's call id: a second press for the same call returns the same lead. */
  callId: codeShapedId(120),
  /** Where the call is in Cape, for the trace on the lead's timeline. */
  callUrl: webUrl,
  /** The number on the call: the lead's mobile, and what a person already here is found by. */
  e164: z.string().regex(/^\+[1-9]\d{6,14}$/, "e164_expected"),
  /** The name the person in Cape typed. Null: nobody asked their name, and the lead is named by its number. */
  name: z.string().trim().min(1).max(200).nullable(),
  /**
   * The Cape person who pressed it, from their session. Fennec's audit names them, and they own the lead when they
   * may open Fennec themselves.
   */
  staffEmail,
});

export type CapeLeadRequest = z.infer<typeof capeLeadRequestSchema>;

export const capeLeadResponseSchema = z.object({
  leadId: codeShapedId(120),
  contactId: codeShapedId(120),
  /** The lead on Fennec's origin. The caller checks the origin before it renders a link. */
  url: webUrl,
  /** False when this call already made it, or the person's open lead took it. */
  created: z.boolean(),
});

export type CapeLeadResponse = z.infer<typeof capeLeadResponseSchema>;

export const capeDoNotCallRequestSchema = z.object({
  refusalId: codeShapedId(120),
  e164: z.string().regex(/^\+[1-9]\d{6,14}$/, "e164_expected"),
  /** How it came onto Cape's list, in Cape's word (`objection`, `tenant-block`, ...): kept as sent, for the audit. */
  source: z.string().min(1).max(40),
  /** Why, as Cape's list says it. Null: nobody gave a reason. */
  reason: z.string().max(200).nullable(),
  /**
   * Set when the no was said about one of Cape's clients: it stops calls for that client only. Absent is the whole
   * company's. A Fennec before it was added drops it and refuses the number for everybody: too much, never too little.
   */
  client: refusedClientSchema.optional(),
});

export type CapeDoNotCallRequest = z.infer<typeof capeDoNotCallRequestSchema>;

/** How many people this request marked (none on a repeat). The number itself is refused either way. */
export const capeDoNotCallResponseSchema = z.object({ marked: z.number().int().nonnegative() });

export type CapeDoNotCallResponse = z.infer<typeof capeDoNotCallResponseSchema>;

/** The most calls one ask names. */
export const CAPE_FOLLOW_UPS_MAX = 20;

export const capeFollowUpsRequestSchema = z.object({
  callIds: boundedArray(codeShapedId(120), CAPE_FOLLOW_UPS_MAX, 1),
});

export const capeFollowUpSchema = z.object({
  callId: codeShapedId(120),
  /** `open`: nobody has taken it. `claimed`: `takenBy` has. `done`: returned or closed. */
  state: z.enum(["open", "claimed", "done"]),
  /** The name of the person in Cape who took it (or, done, who finished it); null while nobody has. */
  takenBy: z.string().max(200).nullable(),
});

export type CapeFollowUp = z.infer<typeof capeFollowUpSchema>;

export const capeFollowUpsResponseSchema = z.object({
  items: boundedArray(capeFollowUpSchema, CAPE_FOLLOW_UPS_MAX),
});

/** The most people one ask carries; a longer list is sent in pieces. */
export const CAPE_CONTACTS_MAX = 25;

const e164 = z.string().regex(/^\+[1-9]\d{6,14}$/, "e164_expected");

export const capeContactsRequestSchema = z.object({
  /** The Cape person who pressed it, from their session: Fennec's audit names them. */
  staffEmail: z.string().trim().toLowerCase().email().max(320),
  people: boundedArray(
    z.object({
      /** Cape's own id for the saved person: the answer is matched by it. */
      ref: codeShapedId(120),
      name: z.string().trim().min(1).max(200),
      company: z.string().trim().max(300).nullable(),
      email: z.string().trim().toLowerCase().email().max(320).nullable(),
      /** The main number first. */
      numbers: boundedArray(e164, 5, 1),
    }),
    CAPE_CONTACTS_MAX,
    1,
  ),
});

export type CapeContactsRequest = z.infer<typeof capeContactsRequestSchema>;

export const capeContactsResponseSchema = z.object({
  results: boundedArray(
    z.object({
      ref: codeShapedId(120),
      contactId: codeShapedId(120),
      /** False: Fennec already had this person (on a number or the email), and nothing was added. */
      created: z.boolean(),
    }),
    CAPE_CONTACTS_MAX,
  ),
});

export type CapeContactsResponse = z.infer<typeof capeContactsResponseSchema>;

