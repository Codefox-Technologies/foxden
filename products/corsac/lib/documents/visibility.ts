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
 * Document sharing — the write side and the SQL side of the ladder.
 *
 * The read-side predicate for a single row lives in
 * `lib/auth/require-api-user.ts#canAccessDocument`, which asks the shared
 * `canView`. This module is what a *list* needs (you cannot run a TypeScript
 * predicate over a table) and what a *change* needs.
 *
 * The two must agree, and the way they are kept agreeing is that neither
 * invents a rule: the SQL below is assembled from `visibleVisibilitiesFor`,
 * which is the same function the shared package tests against `canView`
 * directly. See the parity assertion in `visibility.int.test.ts`.
 */

export type { Visibility };

/**
 * Corsac's fallback for a value the ladder does not recognise.
 *
 * `private`, not `org`. Corsac's column is NOT NULL with a default and has a
 * CHECK constraint, so — unlike Arctic, whose pre-column rows hold a genuine
 * NULL — there is no legacy era whose reading has to be preserved. With no
 * history to protect, an unreadable value should expose nothing.
 */
export const CORSAC_FALLBACK: Visibility = "private";

export function visibilityOf(doc: { visibility?: string | null }): Visibility {
  return effectiveVisibility(doc.visibility, CORSAC_FALLBACK);
}

/**
 * The rung an access decision reads. On the playground every row is
 * `private` whatever its column says: the column is forced at create and
 * widening is refused, and this is the third line, so a row that somehow
 * carries another level (the operator's own, from before the mode was on)
 * still reaches its owner and nobody else.
 */
export function ladderVisibility(doc: { visibility?: string | null }): Visibility {
  return playgroundOn() ? "private" : visibilityOf(doc);
}

/**
 * The list-query clause: rows at a level this viewer may see, OR rows they own.
 *
 * Three arms, mirroring `canView`'s three:
 *
 *  - **level** — `visibility in (...)`, from `visibleVisibilitiesFor`. Never
 *    includes `private`, for anybody.
 *  - **ownership** — `owner_id = me`. How an owner reaches their own private
 *    documents.
 *  - **participation** — deliberately absent. A recipient is a counterparty,
 *    not a dashboard user; they reach their document through its signing token,
 *    and Corsac has never listed somebody else's paper on a signer's dashboard.
 *    `canView` would let a recipient through, so this clause is *narrower* than
 *    the row predicate — which fails closed, and is asserted as an intentional
 *    difference rather than left to be discovered as a bug.
 *  - **share** (0018) — added ONLY when `viewer.email` is present. A document
 *    the viewer's address is explicitly shared into, regardless of its rung.
 *    Orthogonal to the ladder and distinct from participation: a share is a
 *    reader, not a signer. Callers that pass no email (the API/MCP paths) get
 *    exactly the two arms above — the share arm never widens what they see.
 */
export function visibleToViewer(viewer: { id: string; role: Role; email?: string | null }): SQL {
  // The playground: the ownership arm alone. No level reaches anyone (every row
  // is `private` there, `ladderVisibility`), and shares are off.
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
 * Who may void or delete a document they can already reach: its owner, or a person who can manage Corsac (product
 * owner). Reaching it stays the caller's own check (`canAccessDocument` on screen, the MCP tools'
 * `readable`), so this only narrows: a member who sees a document shared with members can open, send and edit it, but
 * not void or delete it. An API key stays owner-only (`requireKeyDocument`), never widened by its creator's role.
 */
export function canRemoveDocument(viewer: { id: string; role: Role }, doc: { ownerId: string | null }): boolean {
  return (doc.ownerId !== null && doc.ownerId === viewer.id) || viewer.role === "admin";
}

/** The refusal everyone else gets, on screen and from the assistant alike. */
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
 * Change a document's sharing level.
 *
 * **Only the owner may.** Not the admins — an admin who could widen a document
 * they were merely shared into could promote any `admins` document to `org` and
 * hand it to the whole company, which is not a power the middle rung is meant
 * to carry. Arctic reaches the same answer for meetings ("Only the owner can
 * change visibility"), and an admin who genuinely needs it can ask.
 *
 * **Deliberately NOT recorded in the document's audit chain.** That chain is
 * hash-linked legal evidence about the signing ceremony, and every payload
 * schema in `lib/audit/events.ts` is `.strict()` for exactly that reason: what
 * goes in gets attested to in a certificate. Who could see a row on an internal
 * dashboard is not evidence about the signing, and putting it in the chain
 * would change what the certificate claims in order to log an org-admin action.
 *
 * One statement, no transaction: the ownership check is a predicate on the
 * UPDATE itself, so a concurrent change of owner cannot land between a read and
 * a write. Zero rows updated means "not yours, or not there" — the same
 * non-disclosure answer `canAccessDocument` gives.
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
  // Fennec is told only of what the whole organisation may open (`lib/suite/may-leave.ts`), so a completed
  // document shared with everyone after it was signed is told now. Loaded here: `lib/suite/notify` pulls in the
  // database client, which this module's unit tests do not have.
  if (next === "org") await (await import("@/lib/suite/notify")).announceNowShared(dbx, documentId);
  return next;
}
