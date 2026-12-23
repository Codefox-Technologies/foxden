import { and, eq, inArray, isNull, or, sql, type SQL } from "drizzle-orm";
import {
  effectiveVisibility,
  isVisibility,
  visibleVisibilitiesFor,
  type Role,
  type Visibility,
} from "@codefox/shared/access";
import type { User } from "@/lib/auth/bootstrap";
import type { DbOrTx } from "@/lib/db/client";
import { documents, documentShares } from "@/lib/db/schema";
import { offOnPlayground, playgroundOn, PlaygroundRefusalError } from "@/lib/playground";

/**
 * The SQL side of the ladder. It must agree with `canAccessDocument` (`lib/auth/require-api-user.ts`), so it
 * is built from `visibleVisibilitiesFor`, which the shared package tests against `canView`.
 */

export type { Visibility };

/**
 * `private`, not `org`: an unreadable value should expose nothing. The column is NOT NULL with a CHECK, so
 * there are no old rows to read otherwise.
 */
export const CORSAC_FALLBACK: Visibility = "private";

export function visibilityOf(doc: { visibility?: string | null }): Visibility {
  return effectiveVisibility(doc.visibility, CORSAC_FALLBACK);
}

/**
 * On the playground every row reads as `private` whatever its column says, so a row from before the mode was
 * on still reaches only its owner.
 */
export function ladderVisibility(doc: { visibility?: string | null }): Visibility {
  return playgroundOn() ? "private" : visibilityOf(doc);
}

/**
 * Rows at a level this viewer may see (never `private`), or rows they own. Recipients are left out on purpose:
 * they reach a document through its signing token, so this is narrower than `canView`. The share arm is added
 * only when `viewer.email` is present, so a caller without one never sees more.
 */
export function visibleToViewer(viewer: { id: string; role: Role; email?: string | null }): SQL {
  // The playground: ownership alone, no level and no shares.
  if (playgroundOn()) return eq(documents.ownerId, viewer.id) as SQL;
  const levels = visibleVisibilitiesFor(viewer);
  const arms: SQL[] = [
    inArray(documents.visibility, levels) as SQL,
    eq(documents.ownerId, viewer.id) as SQL,
  ];
  if (viewer.email) {
    arms.push(
      sql`${documents.id} in (select ${documentShares.documentId} from ${documentShares} where lower(${documentShares.email}) = lower(${viewer.email}))`,
    );
  }
  return or(...arms) as SQL;
}

/**
 * Its owner, or a person who can manage Corsac. The caller must first check that they can reach it
 * (`canAccessDocument`); this only narrows. An API key stays owner-only (`requireKeyDocument`), never widened
 * by its creator's role.
 */
export function canRemoveDocument(viewer: { id: string; role: Role }, doc: { ownerId: string | null }): boolean {
  return (doc.ownerId !== null && doc.ownerId === viewer.id) || viewer.role === "admin";
}

/** The same words on screen and from the assistant. */
export const REMOVE_REFUSAL = "Only the person who owns this document, or a manager, can void or delete it.";

export class UnknownVisibilityError extends Error {
  constructor(value: string) {
    super(`"${value.slice(0, 40)}" is not a sharing level`);
  }
}

export class DocumentNotFoundError extends Error {
  constructor(id: string) {
    super(`No document found for ${id}`);
  }
}

/**
 * Only the owner may, not the managers: one who was merely shared into a document could otherwise hand it to
 * the whole company.
 * Deliberately not in the document's audit chain: that is evidence about the signing, and the certificate
 * attests to it.
 * The ownership check is a predicate on the UPDATE itself, so a change of owner cannot land in between. Zero
 * rows means "not yours, or not there", the same answer for both.
 */
export async function setDocumentVisibility(
  dbx: DbOrTx,
  actor: User,
  documentId: string,
  next: string,
): Promise<Visibility> {
  if (!isVisibility(next)) throw new UnknownVisibilityError(next);
  if (next !== "private" && playgroundOn())
    throw new PlaygroundRefusalError(`${offOnPlayground("Sharing")} Every document here stays private to you.`);
  const updated = await dbx
    .update(documents)
    .set({ visibility: next })
    .where(
      and(
        eq(documents.id, documentId),
        isNull(documents.deletedAt),
        eq(documents.ownerId, actor.id),
      ),
    )
    .returning({ visibility: documents.visibility });
  if (updated.length === 0) throw new DocumentNotFoundError(documentId);
  // Fennec may hear only of what the whole organisation may open (`lib/suite/may-leave.ts`), so a completed
  // document shared with everyone later is told now. Loaded here because `lib/suite/notify` pulls in the
  // database client, which this module's unit tests do not have.
  if (next === "org") await (await import("@/lib/suite/notify")).announceNowShared(dbx, documentId);
  return next;
}
