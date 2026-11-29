/**
 * Outsider delivery (design §11 and §14; phase 2): whether a person outside the organisation, reading a
 * room, may be handed something another product holds. Two purposes:
 *
 * - **`signing`** (phase 2): the signing link a room's deal-document step hands the deal's signatory.
 * - **`view`** (phase 4, rooms by reference): one pinned version of a document another product keeps, shown in
 *   the room without being copied. A Fennec document version (where Fennec keeps its own documents) or a Corsac
 *   signed document, each named with the SHA-256 it was pinned with: when the source's bytes no longer hash to
 *   it, the answer is `changed`, and Library checks the bytes it is handed against it again.
 *
 * - **The source decides, never Library.** Library asks with what it knows of the reader: the address
 *   their link was made for, and whether a code proved it in this room. The source answers
 *   {@link outsiderAllowSchema} (a URL and when it stops being good) or {@link outsiderDenySchema} (a
 *   reason, never prose).
 * - **Anything that fails to parse is a deny, at both ends.** The source answers a request it cannot read
 *   with a deny ({@link parseOutsiderDeliveryRequest}); Library reads an answer it cannot parse, or an
 *   allow already past its time, as a deny ({@link readOutsiderDeliveryAnswer}). Neither end writes its
 *   own schema.
 * - **The URL is a bearer credential.** Library never stores it and hands it only to the reader it asked
 *   for, at once.
 */

import { z } from "zod/v4";
import { codeShapedId } from "./events.ts";

export const OUTSIDER_DELIVERY_VERSION = 1 as const;

/** What the reader would be handed. */
export const OUTSIDER_PURPOSES = ["signing", "view"] as const;
export type OutsiderPurpose = (typeof OUTSIDER_PURPOSES)[number];

/** A document already on a Fennec deal, of one of its pipeline's paper kinds (an NDA). */
const dealDocumentItem = z.object({
  app: z.literal("fennec"),
  type: z.literal("deal-document"),
  dealId: codeShapedId(120),
  /** The pipeline's paper kind, by its key. */
  kind: z.string().min(1).max(80).regex(/^[a-z0-9][a-z0-9_-]*$/, "kind_key_expected"),
});

const sha256 = z.string().regex(/^[a-f0-9]{64}$/, "sha256_hex_expected");

/** One version of a document Fennec keeps itself, pinned by its hash (rooms by reference, phase 4). */
const documentVersionItem = z.object({
  app: z.literal("fennec"),
  type: z.literal("document-version"),
  documentId: codeShapedId(120),
  versionId: codeShapedId(120),
  sha256,
});

/** A Corsac document's sealed PDF, pinned by the hash of its latest sealed revision (phase 4). */
const signedDocumentItem = z.object({
  app: z.literal("corsac"),
  type: z.literal("signed-document"),
  documentId: codeShapedId(120),
  sha256,
});

export const outsiderItemSchema = z.discriminatedUnion("type", [dealDocumentItem, documentVersionItem, signedDocumentItem]);
export type OutsiderItem = z.infer<typeof outsiderItemSchema>;

/** Which items each purpose hands over: a signing link is a deal's paper, and a view is a pinned document. */
export const OUTSIDER_PURPOSE_ITEMS = {
  signing: ["deal-document"],
  view: ["document-version", "signed-document"],
} as const satisfies Record<OutsiderPurpose, readonly OutsiderItem["type"][]>;

export const outsiderDeliveryRequestSchema = z
  .object({
    v: z.literal(OUTSIDER_DELIVERY_VERSION),
    purpose: z.enum(OUTSIDER_PURPOSES),
    item: outsiderItemSchema,
    outsider: z.object({
      /** The address the reader's link was made for, lower-cased. */
      email: z.string().email().max(320),
      /** True only when a code proved that address in this room. */
      verified: z.boolean(),
    }),
    room: z.object({ id: codeShapedId(120), name: z.string().trim().min(1).max(200) }),
  })
  .strict()
  .refine((r) => (OUTSIDER_PURPOSE_ITEMS[r.purpose] as readonly string[]).includes(r.item.type), "item_not_for_purpose");

export type OutsiderDeliveryRequest = z.infer<typeof outsiderDeliveryRequestSchema>;

/** Why the source will not hand it over. */
export const OUTSIDER_DENIALS = [
  /** The request, or the answer, did not parse. */
  "unreadable",
  /** No code proved the reader's address. */
  "unverified",
  /** The reader is not the person it is for (the paper's signatory). */
  "not_signatory",
  /** Nothing to sign: not sent yet, signed, voided, declined or expired. */
  "not_out_for_signature",
  /** No such item, or not on that deal. */
  "not_found",
  /** The source could not get it just now (the signing service did not answer). */
  "unavailable",
  /** The source is not set up for it (no signing service). */
  "not_configured",
  /** The answer allowed it, but its time had already run out. */
  "expired",
  /** Not for anyone outside: internal, confidential, withdrawn, private or voided (phase 4's `view`). */
  "not_deliverable",
  /** The reader is not one of those the source lets have it (Corsac: by default, the document's own recipients). */
  "not_recipient",
  /** The document's bytes no longer hash to the pinned SHA-256. */
  "changed",
] as const;

export type OutsiderDenial = (typeof OUTSIDER_DENIALS)[number];

export const outsiderAllowSchema = z
  .object({
    allow: z.literal(true),
    url: z
      .string()
      .url()
      .max(4000)
      .refine((u) => u.startsWith("https://") || u.startsWith("http://"), "http_url_expected"),
    /** When the source stops vouching for it. */
    expiresAt: z.string().datetime(),
  })
  .strict();

export const outsiderDenySchema = z.object({ deny: z.literal(true), reason: z.enum(OUTSIDER_DENIALS) }).strict();

export const outsiderDeliveryAnswerSchema = z.union([outsiderAllowSchema, outsiderDenySchema]);

export type OutsiderAllow = z.infer<typeof outsiderAllowSchema>;
export type OutsiderDeny = z.infer<typeof outsiderDenySchema>;
export type OutsiderDeliveryAnswer = OutsiderAllow | OutsiderDeny;

export const denyOutsider = (reason: OutsiderDenial): OutsiderDeny => ({ deny: true, reason });

export function allowOutsider(input: { url: string; expiresAt: Date }): OutsiderDeliveryAnswer {
  const parsed = outsiderAllowSchema.safeParse({ allow: true, url: input.url, expiresAt: input.expiresAt.toISOString() });
  return parsed.success ? parsed.data : denyOutsider("unavailable");
}

/** The request the source decides on, or the deny it answers when the request does not parse. */
export function parseOutsiderDeliveryRequest(raw: unknown): { ok: true; request: OutsiderDeliveryRequest } | { ok: false; answer: OutsiderDeny } {
  const parsed = outsiderDeliveryRequestSchema.safeParse(raw);
  return parsed.success ? { ok: true, request: parsed.data } : { ok: false, answer: denyOutsider("unreadable") };
}

/** The request, built here so its version is stamped and its address normalised the same way every time. */
export function buildOutsiderDeliveryRequest(input: Omit<OutsiderDeliveryRequest, "v">): OutsiderDeliveryRequest {
  return outsiderDeliveryRequestSchema.parse({ v: OUTSIDER_DELIVERY_VERSION, ...input, outsider: { ...input.outsider, email: input.outsider.email.trim().toLowerCase() } });
}

/** The source's answer as Library acts on it: anything that does not parse, and an allow past its time, is a deny. */
export function readOutsiderDeliveryAnswer(raw: unknown, now: Date = new Date()): OutsiderDeliveryAnswer {
  const parsed = outsiderDeliveryAnswerSchema.safeParse(raw);
  if (!parsed.success) return denyOutsider("unreadable");
  if ("allow" in parsed.data && Date.parse(parsed.data.expiresAt) <= now.getTime()) return denyOutsider("expired");
  return parsed.data;
}
