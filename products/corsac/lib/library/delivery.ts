import { newToken, sha256Hex } from "@codefox/shared/auth/tokens.ts";
import { corsacLibraryFilePath } from "@codefox/shared/contracts/library-corsac.ts";
import {
  allowOutsider,
  denyOutsider,
  parseOutsiderDeliveryRequest,
  type OutsiderDeliveryAnswer,
} from "@codefox/shared/contracts/outsider-delivery.ts";
import { and, eq, gt, isNull, lt, sql } from "drizzle-orm";
import { env } from "@/lib/config/env";
import type { DbOrTx } from "@/lib/db/client";
import { artifactRevisions, documents, libraryDoorMessages, libraryFileGrants, recipients } from "@/lib/db/schema";
import { visibilityOf } from "@/lib/documents/visibility";
import { newId } from "@/lib/ids";
import { deriveStatus } from "@/lib/lifecycle";
import { latestRevision } from "@/lib/seal/verify";
import { getInstanceSettings } from "@/lib/settings";
import { urlOn } from "@codefox/shared/http/base-path.ts";

/**
 * Corsac's half of Vulpes Library's rooms by reference (Library phase 4,
 * `@codefox/shared/contracts/library-corsac.ts`): may this visitor of this room
 * see this signed document, pinned by its hash? Corsac decides at every view,
 * never Library, and answers with the shared outsider-delivery contract.
 *
 * Allowed only when every one of these holds:
 *
 *  - the request parses, and asks to view a Corsac signed document;
 *  - the document exists, is completed (not voided, declined or deleted) and is
 *    not `private`;
 *  - the pinned hash is that of its latest sealed revision;
 *  - the organisation's setting lets this visitor have it
 *    (`lib/library/setting.ts`: by default, a verified address among the
 *    document's own recipients).
 *
 * An allow is a grant on `corsacLibraryFilePath`: one fetch of that revision's
 * bytes, by Library alone (the files route checks the pair's signature), within
 * {@link LIBRARY_GRANT_SECONDS}. Only the grant's hash is stored.
 */

/** How long a grant is good for. Library fetches at once; this only bounds a slow fetch. */
export const LIBRARY_GRANT_SECONDS = 120;

/**
 * How long a door message's id, and a spent or lapsed grant, are kept. Past the
 * signature's 300 s window the timestamp refuses a replay anyway.
 */
const KEEP_MS = 15 * 60_000;

export async function decideLibraryDelivery(
  dbx: DbOrTx,
  raw: unknown,
  opts: { origin?: string; now?: Date } = {},
): Promise<OutsiderDeliveryAnswer> {
  const parsed = parseOutsiderDeliveryRequest(raw);
  if (!parsed.ok) return parsed.answer;
  const { item, outsider } = parsed.request;
  // A signing link, or another product's document, is not Corsac's to hand over here.
  if (item.type !== "signed-document") return denyOutsider("not_configured");
  const now = opts.now ?? new Date();

  const [doc] = await dbx
    .select({
      id: documents.id,
      kind: documents.kind,
      visibility: documents.visibility,
      sentAt: documents.sentAt,
      completedAt: documents.completedAt,
      declinedAt: documents.declinedAt,
      voidedAt: documents.voidedAt,
      expiresAt: documents.expiresAt,
      deletedAt: documents.deletedAt,
    })
    .from(documents)
    .where(eq(documents.id, item.documentId))
    .limit(1);
  if (!doc || doc.kind !== "document" || doc.deletedAt) return denyOutsider("not_found");
  if (deriveStatus(doc, now) !== "completed" || visibilityOf(doc) === "private")
    return denyOutsider("not_deliverable");
  const revision = await latestRevision(dbx, doc.id);
  // Completed, but its seal has not landed yet: try again shortly.
  if (!revision) return denyOutsider("unavailable");
  if (revision.sha256 !== item.sha256) return denyOutsider("changed");

  const { libraryRoomDelivery } = await getInstanceSettings(dbx);
  if (libraryRoomDelivery === "never") return denyOutsider("not_configured");
  if (!outsider.verified) return denyOutsider("unverified");
  if (libraryRoomDelivery === "recipients" && !(await isRecipient(dbx, doc.id, outsider.email)))
    return denyOutsider("not_recipient");

  const grant = newToken();
  const expiresAt = new Date(now.getTime() + LIBRARY_GRANT_SECONDS * 1000);
  // Spent and lapsed grants go as new ones are made: nothing else reads them.
  await dbx.delete(libraryFileGrants).where(lt(libraryFileGrants.expiresAt, new Date(now.getTime() - KEEP_MS)));
  await dbx.insert(libraryFileGrants).values({
    id: newId("lgr"),
    tokenHash: sha256Hex(grant),
    documentId: doc.id,
    artifactId: revision.id,
    expiresAt,
  });
  // The base URL's own path stays (a Corsac served under /sign).
  const origin = (opts.origin ?? env().BASE_URL).replace(/\/+$/, "");
  return allowOutsider({ url: `${origin}${corsacLibraryFilePath(doc.id)}?grant=${grant}`, expiresAt });
}

/** Any of the document's recipients (signer, approver, viewer or cc), by address. */
async function isRecipient(dbx: DbOrTx, documentId: string, email: string): Promise<boolean> {
  const [row] = await dbx
    .select({ id: recipients.id })
    .from(recipients)
    .where(and(eq(recipients.documentId, documentId), sql`lower(${recipients.email}) = lower(${email.trim()})`))
    .limit(1);
  return Boolean(row);
}

/**
 * Whether this is the first time the door has seen this message id. A signed
 * message is answered once: the same bytes sent again inside the signature's
 * window are a replay.
 */
export async function firstSighting(dbx: DbOrTx, messageId: string, now = new Date()): Promise<boolean> {
  await dbx.delete(libraryDoorMessages).where(lt(libraryDoorMessages.receivedAt, new Date(now.getTime() - KEEP_MS)));
  const inserted = await dbx
    .insert(libraryDoorMessages)
    .values({ id: messageId, receivedAt: now })
    .onConflictDoNothing()
    .returning({ id: libraryDoorMessages.id });
  return inserted.length > 0;
}

/**
 * Spend a grant on one document: the sealed revision it was made for, while
 * the document is still one Corsac would hand over. Used once, whatever
 * happens next; unknown, spent, lapsed and another document's grant all read
 * `not_found`, so a guess learns nothing.
 */
export async function redeemLibraryFileGrant(
  dbx: DbOrTx,
  input: { documentId: string; grant: string },
  now = new Date(),
): Promise<{ ok: true; fileKey: string; title: string } | { ok: false; code: "not_found" | "not_exportable" }> {
  const [spent] = await dbx
    .update(libraryFileGrants)
    .set({ usedAt: now })
    .where(
      and(
        eq(libraryFileGrants.tokenHash, sha256Hex(input.grant)),
        eq(libraryFileGrants.documentId, input.documentId),
        isNull(libraryFileGrants.usedAt),
        gt(libraryFileGrants.expiresAt, now),
      ),
    )
    .returning({ artifactId: libraryFileGrants.artifactId });
  if (!spent) return { ok: false, code: "not_found" };
  const [row] = await dbx
    .select({
      fileKey: artifactRevisions.fileKey,
      title: documents.title,
      visibility: documents.visibility,
      sentAt: documents.sentAt,
      completedAt: documents.completedAt,
      declinedAt: documents.declinedAt,
      voidedAt: documents.voidedAt,
      expiresAt: documents.expiresAt,
      deletedAt: documents.deletedAt,
    })
    .from(artifactRevisions)
    .innerJoin(documents, eq(documents.id, artifactRevisions.documentId))
    .where(eq(artifactRevisions.id, spent.artifactId))
    .limit(1);
  if (!row || row.deletedAt) return { ok: false, code: "not_found" };
  // Made private (or otherwise no longer completed) since the grant: it no longer leaves.
  if (deriveStatus(row, now) !== "completed" || visibilityOf(row) === "private") return { ok: false, code: "not_exportable" };
  return { ok: true, fileKey: row.fileKey, title: row.title };
}
