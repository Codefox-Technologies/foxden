import { z } from "zod/v4";
import { boundedArray } from "../validation/bounded-array-v4.ts";
import { codeShapedId } from "./events.ts";

/**
 * Culpeo and Fennec know each other's people (FNC-550).
 * Culpeo's conversation panel asks Fennec who a visitor is, by the email they gave, and "Add as a lead" asks Fennec
 * to open an inbound lead from the conversation. Both are asked by Culpeo's server, never the browser.
 *
 * One secret per pair, `CULPEO_FENNEC_SECRET`.
 *
 * The same pair answers the other way too: Fennec asks Culpeo which support conversations a person or a company's
 * people have, for the Support card on their record.
 */

/** Several people can share an address (a shared inbox); past five, a picker stops helping. */
export const CULPEO_LOOKUP_MAX_MATCHES = 5;

const email = z.string().trim().toLowerCase().email().max(320);
/** A link back to the other product. Only ever http(s): it is drawn as a link. */
const webUrl = z.string().max(2000).url().refine((v) => /^https?:\/\//i.test(v), "http_url_expected");

export const culpeoLookupRequestSchema = z.object({
  email,
  /**
   * The support person looking, from their Culpeo session. The last meeting and the last call are answered only to
   * one who may open Fennec themselves; absent (an older Culpeo), they are left out.
   */
  reader: email.optional(),
  /**
   * Also who looks after them, for the notice Culpeo gives that person when a conversation starts. Asked by its worker,
   * never for a screen. An older Fennec ignores it and answers no `ownerEmail`.
   */
  owner: z.literal(true).optional(),
});

export const culpeoMatchSchema = z.object({
  contactId: codeShapedId(120),
  name: z.string().min(1).max(200),
  company: z.string().max(300).nullable(),
  /** The company's id in Fennec (null: none), for Library's client space. Optional and never strict, as Cape's. */
  companyId: codeShapedId(120).nullable().optional(),
  /** Their open deal, when they have one: what the line says first. */
  deal: z.object({ title: z.string().max(300), stage: z.string().max(200) }).nullable(),
  /** Else their lead still being worked, by its stage's label. */
  lead: z.object({ status: z.string().max(200) }).nullable(),
  /** The record on Fennec's origin (the deal, else the lead, else the contact). The caller checks the origin. */
  url: webUrl,
  /**
   * Only when `owner` was asked: the address of whoever owns the open deal, else the lead being worked, while that
   * person may open Fennec. Null: nobody.
   */
  ownerEmail: email.nullable().optional(),
  /**
   * Their last meeting in Arctic and their last call in Cape, as Fennec's timeline holds them: when it was, and the
   * address that opens it in its own product. Absent or null: none, a reader Fennec does not let in, or an older
   * Fennec. Optional and never strict, as
   * `companyId` is. The caller draws a link only on the origin it knows that product by.
   */
  lastMeeting: z.object({ at: z.string().datetime(), url: webUrl }).nullable().optional(),
  lastCall: z.object({ at: z.string().datetime(), url: webUrl }).nullable().optional(),
});

export type CulpeoMatch = z.infer<typeof culpeoMatchSchema>;

export const culpeoLookupResponseSchema = z.object({
  matches: boundedArray(culpeoMatchSchema, CULPEO_LOOKUP_MAX_MATCHES),
});

export const culpeoLeadRequestSchema = z.object({
  /** Culpeo's conversation id: a second press for the same conversation returns the same lead. */
  conversationId: codeShapedId(120),
  /** Where the conversation is in Culpeo, for the trace on the lead's timeline. */
  conversationUrl: webUrl,
  name: z.string().trim().min(1).max(200),
  email,
  company: z.string().trim().max(300).nullable(),
  /** The visitor's first message, the lead's note. */
  message: z.string().max(5000).nullable(),
  /** The Culpeo person who pressed it: the Fennec user with this email owns the lead, if there is one. */
  staffEmail: email.nullable(),
});

export type CulpeoLeadRequest = z.infer<typeof culpeoLeadRequestSchema>;

export const culpeoLeadResponseSchema = z.object({
  leadId: codeShapedId(120),
  contactId: codeShapedId(120),
  url: webUrl,
  /** False when this conversation already made it, or the person's open lead took it. */
  created: z.boolean(),
});

export type CulpeoLeadResponse = z.infer<typeof culpeoLeadResponseSchema>;

/** A company's people, at most this many addresses in one ask. */
export const CULPEO_SUPPORT_MAX_EMAILS = 50;
/** The card's rows: every conversation still open first, then the latest resolved ones, at most this many. */
export const CULPEO_SUPPORT_MAX_CONVERSATIONS = 10;
/** A resolved conversation is recent for this many days after its last activity. */
export const CULPEO_SUPPORT_RECENT_DAYS = 90;

export const culpeoSupportRequestSchema = z.object({
  /** The person looking at the record, from their Fennec session. */
  reader: email,
  emails: boundedArray(email, CULPEO_SUPPORT_MAX_EMAILS, 1),
  /** Also count what these people started since then, for whoever renews the client. An older Culpeo ignores it. */
  since: z.string().datetime({ offset: true }).optional(),
});

export const CULPEO_SUPPORT_STATUSES = ["open", "waiting", "resolved"] as const;

export const culpeoSupportConversationSchema = z.object({
  /** Culpeo's conversation id. */
  id: codeShapedId(120),
  /** Whose it is: the address it was found by, one of those asked. */
  email,
  /** False while that address is only the visitor's word: a web chat's email is never checked. */
  emailVerified: z.boolean(),
  /** The conversation's subject as Culpeo lists it: one line, never a message. */
  subject: z.string().max(200),
  status: z.enum(CULPEO_SUPPORT_STATUSES),
  /** The inbox it came in through, by name. */
  inbox: z.string().max(200),
  lastActivityAt: z.string().datetime(),
  /** Who has it: the person it is assigned to, by name, or null for nobody. */
  assignee: z.string().max(200).nullable(),
  /** True while Culpeo's agent is answering it and no person has taken it. */
  agent: z.boolean(),
  /** The conversation on Culpeo's origin. The caller checks the origin. */
  url: webUrl,
});

export type CulpeoSupportConversation = z.infer<typeof culpeoSupportConversationSchema>;

export const culpeoSupportResponseSchema = z.object({
  conversations: boundedArray(culpeoSupportConversationSchema, CULPEO_SUPPORT_MAX_CONVERSATIONS),
  /** How many of these people's conversations that the reader may open are not resolved, those past the cap included. */
  open: z.number().int().min(0),
  /** How many open or recent conversations the cap left out. */
  more: z.number().int().min(0),
  /** How many they started since the day asked about, whatever became of them. Absent when none was asked about. */
  started: z.number().int().min(0).optional(),
});

export type CulpeoSupportResponse = z.infer<typeof culpeoSupportResponseSchema>;
