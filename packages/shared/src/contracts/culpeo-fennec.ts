import { z } from "zod/v4";
import { boundedArray } from "../validation/bounded-array-v4.ts";
import { codeShapedId } from "./events.ts";

/**
 * Culpeo and Fennec know each other's people (FNC-550).
 * Culpeo's conversation panel asks Fennec who a visitor is, by the email they gave, and "Add as a lead" asks Fennec
 * to open an inbound lead from the conversation. Both are asked by Culpeo's server, never the browser.
 *
 * The same door as Cape's lookup (`./contact-lookup.ts`): a read that returns personal data and a write, so the
 * request is timestamped and signed over `${timestamp}.${body}` with the pair secret, 300 s skew. The signing is
 * Cape's, imported rather than copied. One secret per pair, `CULPEO_FENNEC_SECRET`.
 */
export { signContactLookup as signCulpeoRequest, verifyContactLookup as verifyCulpeoRequest } from "./contact-lookup.ts";

/** On Fennec's origin. */
export const CULPEO_LOOKUP_PATH = "/api/integrations/culpeo/lookup";
export const CULPEO_LEAD_PATH = "/api/integrations/culpeo/lead";

/** Several people can share an address (a shared inbox); past five, a picker stops helping. */
export const CULPEO_LOOKUP_MAX_MATCHES = 5;

const email = z.string().trim().toLowerCase().email().max(320);
/** A link back to the other product. Only ever http(s): it is drawn as a link. */
const webUrl = z.string().max(2000).url().refine((v) => /^https?:\/\//i.test(v), "http_url_expected");

export const culpeoLookupRequestSchema = z.object({ email });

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
