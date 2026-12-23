import { z } from "zod/v4";
import { boundedArray } from "../validation/bounded-array-v4.ts";
import { codeShapedId } from "./events.ts";

/**
 * Fennec and Sechura: a client account in Sechura is a company in Fennec, and Fennec shows the work.
 *
 * Every request names the person it is for (`viewerEmail`), inside the signed body, and the product that owns what is
 * read decides what that person may see. Somebody with no place there is answered `no_access` before anything else is
 * looked at, so the answer tells them nothing.
 *
 * - **Find a company** (`company.search`): a manager linking a client account in Sechura
 *   searches Fennec's companies by name. Fennec answers a few, by name.
 * - **One company** (`company.read`): the company an account is linked to, by Fennec's id,
 *   as it is now: its name and where it opens in Fennec, read as Sechura's page opens and never kept, so the name has
 *   one owner. With `people`, the company's people who have an email address, which Sechura offers as portal
 *   contacts when a manager asks for them.
 * - **The work** (`work.of_company`): the open records of the client account linked to a Fennec
 *   company, for the Work card on Fennec's company and deal pages, as the person looking may read them in Sechura.
 *   Sechura's own access rules decide every record.
 * - **A won deal** (`deal.read`): what Sechura needs to make the client's project when a
 *   deal is won: the deal's title, its company, its value and its owner. The suite event that starts it
 *   (`fennec.deal.won`) names nobody, so Sechura asks. The
 *   one ask here that names no person, since nobody is looking when it is asked, so it says who and what of a won deal
 *   alone, and of any other deal nothing but whether it is open or lost.
 * - **What was delivered** (`workDelivered`, on Sechura's suite door): what was finished for a company since a day, for
 *   whoever renews it in Fennec, as that person may read it.
 * - **What a deal became** (`work.of_deal`): the records an automation there made from one
 *   deal, for that deal's page in Fennec, as the person looking. A record they may not open is counted, never named:
 *   the person who won the deal learns that its project exists, and nothing about it.
 *
 * With one secret per pair, `SECHURA_FENNEC_SECRET`, through the suite door (`../suite/door.ts`).
 * Nothing is asked or answered while the secret is
 * unset.
 */

/** A picker's worth of companies, the people one import offers, and the records one card lists. */
export const SECHURA_COMPANIES_MAX = 10;
export const SECHURA_COMPANY_PEOPLE_MAX = 200;
export const FENNEC_WORK_MAX = 20;
/** The names one record's "who has it" carries. */
export const FENNEC_WORK_PEOPLE_MAX = 5;
const id = codeShapedId(120);
const email = z.string().trim().toLowerCase().email().max(320);
/** A link to the other product. Only ever http(s): it is drawn as a link. The caller checks the origin. */
const webUrl = z.string().max(2000).url().refine((v) => /^https?:\/\//i.test(v), "http_url_expected");

/** The reader has no place in the product that was asked. Said before anything else is looked at. */
const noAccess = z.object({ state: z.literal("no_access") });

export const sechuraCompaniesRequestSchema = z.object({ q: z.string().trim().min(1).max(200), viewerEmail: email });
export type SechuraCompaniesRequest = z.infer<typeof sechuraCompaniesRequestSchema>;

export const sechuraCompanySchema = z.object({
  id,
  name: z.string().min(1).max(300),
  /** What tells two companies of one name apart, as Fennec holds them. */
  website: z.string().max(500).nullable(),
  location: z.string().max(200).nullable(),
  /** The company's page on Fennec's origin. */
  url: webUrl,
});
export type SechuraCompany = z.infer<typeof sechuraCompanySchema>;

export const sechuraCompaniesResponseSchema = z.discriminatedUnion("state", [
  noAccess,
  z.object({ state: z.literal("found"), companies: boundedArray(sechuraCompanySchema, SECHURA_COMPANIES_MAX) }),
]);
export type SechuraCompaniesResponse = z.infer<typeof sechuraCompaniesResponseSchema>;

export const sechuraCompanyRequestSchema = z.object({
  companyId: id,
  viewerEmail: email,
  /** Also answer the company's people who have an email address. */
  people: z.boolean(),
});
export type SechuraCompanyRequest = z.infer<typeof sechuraCompanyRequestSchema>;

/**
 * One of the company's people, as Fennec holds them. The address is Fennec's own text, not a checked mailbox:
 * Sechura applies its own rule for one plain mailbox before it adds anyone, and leaves the others out.
 */
export const sechuraCompanyPersonSchema = z.object({
  contactId: id,
  name: z.string().min(1).max(300),
  email: z.string().trim().toLowerCase().min(3).max(320),
});

export const sechuraCompanyResponseSchema = z.discriminatedUnion("state", [
  noAccess,
  /** Fennec has no such company (deleted, or merged into another). */
  z.object({ state: z.literal("gone") }),
  z.object({
    state: z.literal("found"),
    company: sechuraCompanySchema,
    /** Empty unless asked for. `more`: the company has people past the cap. */
    people: boundedArray(sechuraCompanyPersonSchema, SECHURA_COMPANY_PEOPLE_MAX),
    more: z.boolean(),
  }),
]);
export type SechuraCompanyResponse = z.infer<typeof sechuraCompanyResponseSchema>;

export const fennecWorkRequestSchema = z.object({
  companyId: id,
  viewerEmail: email,
});
export type FennecWorkRequest = z.infer<typeof fennecWorkRequestSchema>;

export const fennecWorkRecordSchema = z.object({
  id,
  title: z.string().max(500),
  /** The board it is on, when the viewer holds that board. */
  board: z.string().max(200).nullable(),
  /** Its stage, in the board's own word; null when its type has no status. */
  stage: z.string().max(200).nullable(),
  /** Who has it, by name. */
  people: boundedArray(z.string().min(1).max(200), FENNEC_WORK_PEOPLE_MAX),
  /** Its due date in Sechura's workspace time zone, `YYYY-MM-DD`. */
  due: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "date_expected").nullable(),
  /** The record on Sechura's origin. */
  url: webUrl,
});
export type FennecWorkRecord = z.infer<typeof fennecWorkRecordSchema>;

export const fennecWorkResponseSchema = z.discriminatedUnion("state", [
  noAccess,
  /** No live client account in Sechura is linked to this company. */
  z.object({ state: z.literal("unlinked") }),
  z.object({
    state: z.literal("linked"),
    /** The client account's name in Sechura. */
    account: z.string().min(1).max(200),
    /** Open records the viewer may read, soonest due first. */
    records: boundedArray(fennecWorkRecordSchema, FENNEC_WORK_MAX),
    /** How many more open records the viewer may read than `records` carries. */
    more: z.number().int().min(0).max(1_000_000),
  }),
]);
export type FennecWorkResponse = z.infer<typeof fennecWorkResponseSchema>;

export const sechuraDealRequestSchema = z.object({ dealId: id });

export const sechuraDealResponseSchema = z.discriminatedUnion("state", [
  /** Fennec has no such deal (deleted, or merged into another). */
  z.object({ state: z.literal("gone") }),
  z.object({ state: z.literal("open") }),
  z.object({ state: z.literal("lost") }),
  z.object({
    state: z.literal("won"),
    title: z.string().max(500),
    company: z.object({ id, name: z.string().min(1).max(300), url: webUrl }).nullable(),
    /** In minor units (cents) of `currency`; null when nobody set one. */
    value: z.number().int().nullable(),
    currency: z.string().regex(/^[A-Z]{3}$/),
    /** Whose deal it is, by the address they sign in with; null when nobody holds it or they have left. */
    ownerEmail: email.nullable(),
  }),
]);
export type SechuraDealResponse = z.infer<typeof sechuraDealResponseSchema>;

export const fennecDealWorkRequestSchema = z.object({ dealId: id, viewerEmail: email });
export type FennecDealWorkRequest = z.infer<typeof fennecDealWorkRequestSchema>;

export const fennecDealWorkResponseSchema = z.discriminatedUnion("state", [
  noAccess,
  z.object({
    state: z.literal("found"),
    /** What was made from the deal and the viewer may read, open or finished, oldest first. */
    records: boundedArray(fennecWorkRecordSchema, FENNEC_WORK_MAX),
    /** How many more were made that the viewer may not open. */
    hidden: z.number().int().min(0).max(1_000_000),
  }),
]);
export type FennecDealWorkResponse = z.infer<typeof fennecDealWorkResponseSchema>;

/** The latest finished records one answer names. */
export const FENNEC_DELIVERED_MAX = 3;
export const fennecDeliveredRequestSchema = z.object({ companyId: id, viewerEmail: email, since: z.string().datetime({ offset: true }) });
export type FennecDeliveredRequest = z.infer<typeof fennecDeliveredRequestSchema>;
export const fennecDeliveredResponseSchema = z.discriminatedUnion("state", [
  noAccess,
  z.object({ state: z.literal("unlinked") }),
  z.object({
    state: z.literal("linked"),
    /** Records finished since then, still finished, that the viewer may read. */
    finished: z.number().int().min(0).max(1_000_000),
    /** The latest of them, and when each was finished. */
    latest: boundedArray(z.object({ id, title: z.string().max(500), at: z.string().datetime({ offset: true }), url: webUrl }), FENNEC_DELIVERED_MAX),
    open: z.number().int().min(0).max(1_000_000),
    /** Of the open ones, past their due date today. */
    late: z.number().int().min(0).max(1_000_000),
  }),
]);
export type FennecDeliveredResponse = z.infer<typeof fennecDeliveredResponseSchema>;
