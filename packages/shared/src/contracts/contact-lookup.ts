import { boundedArray } from "../validation/bounded-array-v4.ts";
/**
 * Cape asks Fennec who is on a number (stage 9): the ringing card's name, the calls list's name, and Fennec's
 * do-not-call flag. A read that returns personal data, so unlike the event webhooks a replay matters: the request is
 * timestamped and the signature covers `${timestamp}.${body}` (the pattern Fennec's acquisition endpoint verifies),
 * with the suite's 300 s skew. One secret per pair, `CAPE_FENNEC_SECRET`.
 */

import { z } from "zod/v4";
import { codeShapedId } from "./events.ts";
import { DEFAULT_MAX_SKEW_SECONDS, TIMESTAMP_HEADER } from "./feed-client.ts";
import { SIGNATURE_HEADER, signBody, signedBodyPayload, verifySignature } from "./hmac.ts";

/** On Fennec's origin. */
export const CONTACT_LOOKUP_PATH = "/api/integrations/cape/lookup";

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
});

/** The headers for one lookup POST of exactly `body`. */
export function signContactLookup(
  body: string,
  secret: string,
  now: () => Date = () => new Date(),
): Record<string, string> {
  const timestamp = Math.floor(now().getTime() / 1000).toString();
  return {
    "content-type": "application/json",
    [TIMESTAMP_HEADER]: timestamp,
    [SIGNATURE_HEADER]: signBody(signedBodyPayload(timestamp, body), secret),
  };
}

export type VerifyContactLookupResult =
  | { ok: true }
  | { ok: false; code: "bad_timestamp" | "stale_request" | "bad_signature" };

/** Over the RAW body. Never throws: a bad format and a bad key read the same. */
export function verifyContactLookup(input: {
  rawBody: string;
  headers: { get(name: string): string | null };
  secret: string;
  now?: () => Date;
}): VerifyContactLookupResult {
  const { rawBody, headers, secret, now = () => new Date() } = input;
  const timestamp = headers.get(TIMESTAMP_HEADER);
  if (!timestamp || !/^\d+$/.test(timestamp)) return { ok: false, code: "bad_timestamp" };
  const skew = Math.abs(Math.floor(now().getTime() / 1000) - Number(timestamp));
  if (!Number.isFinite(skew) || skew > DEFAULT_MAX_SKEW_SECONDS) return { ok: false, code: "stale_request" };
  if (!verifySignature(signedBodyPayload(timestamp, rawBody), secret, headers.get(SIGNATURE_HEADER))) {
    return { ok: false, code: "bad_signature" };
  }
  return { ok: true };
}
