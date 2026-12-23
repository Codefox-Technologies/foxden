/**
 * Library → Corsac (Library phase 4, rooms by reference; design §11.1 and §14): a room shows a Corsac signed
 * document without copying it, and Corsac decides at every view whether that visitor may have it. The door is a
 * pair, as Library ↔ Fennec is (`./library-fennec.ts`): one secret, `LIBRARY_CORSAC_SECRET`
 * (`libraryCorsacShape`, spread by both products), never the organisation's service identity's key, whose download
 * is owner-only.
 *
 * - **One message,** `delivery.decide`, carrying
 *   `library.outsider.delivery`, whose `delivery` Corsac reads with `parseOutsiderDeliveryRequest` and answers
 *   with the outsider-delivery contract (`./outsider-delivery.ts`): an allow (a short-lived grant on
 *   {@link corsacLibraryFilePath}, which serves only that sealed PDF, only to Library) or a deny.
 * - **The envelope's `orgId` names the Library organisation** (`org_<domain>`), and `id` is the message's own.
 */

import { z } from "zod/v4";
import { codeShapedId } from "./events.ts";

export const LIBRARY_CORSAC_VERSION = 1 as const;

/** On Corsac's origin: the sealed PDF an allow grants, served to Library alone. */
export function corsacLibraryFilePath(documentId: string): string {
  return `/api/suite/library/files/${encodeURIComponent(documentId)}`;
}

const fromLibrary = {
  v: z.literal(LIBRARY_CORSAC_VERSION),
  source: z.literal("library"),
  /** `org_<domain>`: the Library organisation. */
  orgId: codeShapedId(120),
  /** The message's own id, the same on every retry. */
  id: codeShapedId(160),
  emittedAt: z.string().datetime(),
};

/**
 * The outsider-delivery decision. `delivery` is read by Corsac with `parseOutsiderDeliveryRequest`, so a request
 * it cannot read is answered with a deny rather than refused.
 */
export const libraryCorsacDeliverySchema = z.object({ ...fromLibrary, type: z.literal("library.outsider.delivery"), delivery: z.unknown() });

/** What `delivery.decide` carries. */
export const libraryToCorsacSchema = z.discriminatedUnion("type", [libraryCorsacDeliverySchema]);
export type LibraryToCorsac = z.infer<typeof libraryToCorsacSchema>;

/** A message, stamped: everything but the stamp is the caller's. */
export function buildLibraryToCorsac(input: { orgId: string; id: string; emittedAt?: Date; delivery: unknown }): LibraryToCorsac {
  return libraryToCorsacSchema.parse({
    v: LIBRARY_CORSAC_VERSION,
    source: "library",
    orgId: input.orgId,
    id: input.id,
    emittedAt: (input.emittedAt ?? new Date()).toISOString(),
    type: "library.outsider.delivery",
    delivery: input.delivery,
  });
}

