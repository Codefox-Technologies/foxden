import { and, desc, eq, inArray, isNotNull, sql as raw } from "drizzle-orm";
import type { DbOrTx } from "@/db/client";
import { activities, contacts, googleConnections, googleSyncedItems, microsoftConnections } from "@/db/schema";
import { deleteActivity, writeAudit } from "@/modules/activities/service";
import { getAccessToken as microsoftToken } from "@/modules/integrations/microsoft/connection";
import { graphMessageStatuses } from "@/modules/integrations/microsoft/graph";
import { getAccessToken } from "./connection";
import { mapLimit } from "@codefox/shared/integrations/api";
import { gmailGetMessage } from "@codefox/shared/integrations/google-api";
import { direction, keepReason, type MissingRow } from "./draft-retraction";

/**
 * The synced-email ledger, readable and clearable from inside the app.
 *
 * `scripts/retract-synced-drafts.ts` has been the only way to see or clear the
 * Gmail rows left behind by the pre-guard draft bug, and it is a
 * `docker compose exec` on the production box. That is the wrong shape for a
 * problem a sales manager is looking at: Bastian can see the leftover drafts on
 * his contacts, and the only person who can do anything about them is whoever
 * has a shell. Worse, the residue is not a one-off — a rep who deletes a draft
 * out of Gmail after it synced makes another one, and there is no reason for
 * that to need an engineer.
 *
 * So the query, the Gmail check and the retraction move here, where a settings
 * page and the script can share one implementation. The two keep-rules stay in
 * `draft-retraction.ts`, which has their tests and their reasoning; what this
 * file adds is {@link isResidue}, which composes them with Gmail's verdict into
 * the one question a screen asks — is this row safe to tick for deletion.
 */

/**
 * How many rows a read of the ledger returns by default. The ledger holds a row
 * per synced *message*, not per leftover draft, so it grows with the mailbox,
 * and a `?check=1` over an uncapped read is one Gmail call per row of it.
 */
export const SYNCED_EMAIL_LIMIT = 200;

/**
 * A synced email row, joined to the activity it wrote and the contact it sits on.
 *
 * No `body`: nothing that reads this list shows it, and every row dragging a
 * full mail out of TOAST is what made the uncapped read expensive.
 */
export interface SyncedEmailRow extends Omit<MissingRow, "body"> {
  activityId: string;
  /** The Gmail message id to ask about — `null` when the row records none. */
  gmailId: string | null;
  /** Whose mailbox wrote it: an `outlook-*` source is Microsoft 365's, anything else Google's. */
  provider: "google" | "microsoft";
  /** The Outlook (immutable) message id to ask about, for a Microsoft row. */
  outlookId: string | null;
}

/** What Gmail says about a message id now. */
export type GmailStatus = "draft" | "real" | "missing" | "error" | "unknown";

/**
 * The newest synced emails that still point at a timeline entry, capped.
 *
 * Retracted rows are excluded by the `isNotNull` — they have already been dealt
 * with, and the ledger keeps them only so the sync does not write them back.
 *
 * `scripts/retract-synced-drafts.ts` runs its own uncapped query and stays the
 * exhaustive lever; this read is the one a person waits on.
 */
export async function listSyncedEmails(
  db: DbOrTx,
  limit = SYNCED_EMAIL_LIMIT,
  offset = 0,
): Promise<{ rows: SyncedEmailRow[]; total: number }> {
  const countRow = db
    .select({ n: raw<number>`count(*)::int` })
    .from(googleSyncedItems)
    .where(and(eq(googleSyncedItems.itemKind, "email"), isNotNull(googleSyncedItems.activityId)));

  const page = db
    .select({
      ledgerId: googleSyncedItems.id,
      userId: googleSyncedItems.userId,
      activityId: googleSyncedItems.activityId,
      externalId: googleSyncedItems.externalId,
      gmailMessageId: raw<string | null>`${activities.payload}->>'gmailMessageId'`,
      outlookMessageId: raw<string | null>`${activities.payload}->>'outlookMessageId'`,
      source: raw<string | null>`${activities.payload}->>'source'`,
      title: activities.title,
      occurredAt: activities.occurredAt,
      participants: activities.participants,
      contactId: contacts.id,
      firstName: contacts.firstName,
      lastName: contacts.lastName,
      // Direction is not recorded on the activity: participants[0] is the
      // sender, and the mailbox is what says whether that sender is us. The
      // mailbox of the provider that wrote the row: one person may have both.
      mailbox: raw<string | null>`CASE WHEN ${activities.payload}->>'source' LIKE 'outlook-%'
        THEN ${microsoftConnections.accountEmail} ELSE ${googleConnections.accountEmail} END`,
    })
    .from(googleSyncedItems)
    .innerJoin(activities, eq(activities.id, googleSyncedItems.activityId))
    .innerJoin(contacts, eq(contacts.id, googleSyncedItems.contactId))
    .leftJoin(googleConnections, eq(googleConnections.userId, googleSyncedItems.userId))
    .leftJoin(microsoftConnections, eq(microsoftConnections.userId, googleSyncedItems.userId))
    .where(and(eq(googleSyncedItems.itemKind, "email"), isNotNull(googleSyncedItems.activityId)))
    // Newest first, not oldest: a cap on the chronological order would keep the
    // oldest rows and hide exactly the recent residue the page is opened for.
    // `id` breaks the tie so the ordering is total — without it two rows sharing
    // an `occurred_at` at the page boundary could appear on both pages or
    // neither, which on a page whose buttons DELETE things is not acceptable.
    .orderBy(desc(activities.occurredAt), desc(googleSyncedItems.id))
    .limit(limit)
    .offset(offset);

  const [rows, [count]] = await Promise.all([page, countRow]);

  return {
    total: count?.n ?? 0,
    rows: rows.map((r) => ({
      provider: r.source?.startsWith("outlook-") ? ("microsoft" as const) : ("google" as const),
      outlookId: r.outlookMessageId,
      ledgerId: r.ledgerId,
      userId: r.userId,
      activityId: r.activityId as string,
      // The payload field first; the `gmail:` fallback key second, for rows that
      // predate it being written. Neither means the row cannot be asked about.
      gmailId:
        r.gmailMessageId ??
        (r.externalId.startsWith("gmail:") ? r.externalId.slice("gmail:".length) : null),
      contactId: r.contactId,
      contactName: `${r.firstName ?? ""} ${r.lastName ?? ""}`.trim(),
      mailbox: r.mailbox,
      title: r.title ?? "(no subject)",
      occurredAt: r.occurredAt,
      source: r.source,
      participants: r.participants ?? [],
    })),
  };
}

/**
 * Ask the mailbox each row came from about it (Gmail for a Google row, Outlook
 * for a Microsoft 365 one), one access token per mailbox rather than per
 * message. A row with no message id, or one whose mailbox is disconnected, is
 * reported rather than guessed at — "we could not ask" must never read as
 * "it is gone".
 */
export async function checkGmailStatus(
  db: DbOrTx,
  rows: SyncedEmailRow[],
): Promise<Map<string, GmailStatus>> {
  const status = new Map<string, GmailStatus>();
  const byUser = new Map<string, SyncedEmailRow[]>();
  const outlookByUser = new Map<string, SyncedEmailRow[]>();
  for (const row of rows) {
    if (row.provider === "microsoft") {
      if (!row.outlookId) status.set(row.ledgerId, "unknown");
      else outlookByUser.set(row.userId, [...(outlookByUser.get(row.userId) ?? []), row]);
      continue;
    }
    if (!row.gmailId) {
      status.set(row.ledgerId, "unknown");
      continue;
    }
    const list = byUser.get(row.userId);
    if (list) list.push(row);
    else byUser.set(row.userId, [row]);
  }

  for (const [userId, items] of byUser) {
    let accessToken: string;
    try {
      ({ accessToken } = await getAccessToken(db, userId));
    } catch {
      for (const row of items) status.set(row.ledgerId, "error");
      continue;
    }
    // Same cap the sync uses — Gmail throttles concurrent requests per user.
    const verdicts = await mapLimit(items, 5, (row) => verify(row.gmailId!, accessToken));
    items.forEach((row, i) => status.set(row.ledgerId, verdicts[i] ?? "error"));
  }

  for (const [userId, items] of outlookByUser) {
    let accessToken: string;
    try {
      ({ accessToken } = await microsoftToken(db, userId));
    } catch {
      for (const row of items) status.set(row.ledgerId, "error");
      continue;
    }
    const verdicts = await graphMessageStatuses(accessToken, items.map((row) => row.outlookId!));
    items.forEach((row, i) => status.set(row.ledgerId, verdicts[i] ?? "error"));
  }
  return status;
}

/** `minimal` returns the id and the labels and nothing else — the cheapest call that answers this. */
async function verify(gmailId: string, accessToken: string): Promise<GmailStatus> {
  try {
    const msg = await gmailGetMessage<{ labelIds?: string[] }>(accessToken, gmailId, "minimal");
    return (msg.labelIds ?? []).includes("DRAFT") ? "draft" : "real";
  } catch (err) {
    // `instanceof` is not usable here: the error class is not exported from the
    // image this runs inside. The error carries `status`; read it.
    const s =
      typeof err === "object" && err !== null && typeof (err as { status?: unknown }).status === "number"
        ? (err as { status: number }).status
        : null;
    return s === 404 ? "missing" : "error";
  }
}

/**
 * Retract the named rows: delete the timeline entry and keep the ledger row
 * with a null pointer. That pair is the tombstone `shouldRerecord` reads, so
 * the background sync will not write the message back.
 *
 * Returns the ids actually retracted — a row already retracted, or one whose
 * activity is a kind the service refuses to delete, is skipped rather than
 * reported as done.
 */
export async function retractSyncedEmails(
  tx: DbOrTx,
  ledgerIds: string[],
  /** Null for the operator script, which runs with no signed-in user. */
  actorUserId: string | null,
): Promise<string[]> {
  if (ledgerIds.length === 0) return [];
  const rows = await tx
    .select({ id: googleSyncedItems.id, activityId: googleSyncedItems.activityId })
    .from(googleSyncedItems)
    .where(
      and(
        eq(googleSyncedItems.itemKind, "email"),
        isNotNull(googleSyncedItems.activityId),
        inArray(googleSyncedItems.id, ledgerIds),
      ),
    );

  const done: string[] = [];
  for (const row of rows) {
    // `deleteActivity` is what nulls the ledger pointer, so the tombstone is
    // written by the same code the timeline's own delete button goes through —
    // there is no second way of expressing "retracted" to drift from.
    const deleted = await deleteActivity(tx, row.activityId!);
    if (!deleted) continue;
    await writeAudit(tx, {
      actorUserId,
      action: "gmail_sync.retracted",
      entityType: "google_synced_item",
      entityId: row.id,
      before: { activityId: row.activityId, title: deleted.title },
    });
    done.push(row.id);
  }
  return done;
}

/**
 * The one thing the UI needs that the rules already decide: whether a row is
 * safe to leave alone without asking a person. Re-exported so a page does not
 * have to know that the reasoning lives in `draft-retraction`.
 */
export function autoKeepReason(row: SyncedEmailRow): string | null {
  return keepReason(row);
}

/**
 * Is this row residue — the thing the settings page's one-press select ticks,
 * and therefore the thing a person is about to delete off a timeline?
 *
 * Two halves, and both are required. Gmail must no longer call it a real
 * message (`missing` — the id does not resolve — or `draft` — it says so
 * outright), AND neither keep-rule may have settled it: an inbound message is
 * not a draft of ours, and a hand-imported row was put on the timeline by a rep
 * pressing a button rather than by the sync.
 *
 * `error` and `unknown` are deliberately not residue. "We could not ask" must
 * never widen a bulk delete — a mailbox that has been disconnected would
 * otherwise turn every one of its rows into a candidate at the moment nobody
 * can check them.
 *
 * This lived inline in the page until 3 September. It belongs here, beside the
 * rules it composes: the page was quietly deciding what counts as residue while
 * `draft-retraction`'s own docstring says that decision is not made there.
 */
export function isResidue(row: SyncedEmailRow, status: GmailStatus | undefined): boolean {
  if (status !== "missing" && status !== "draft") return false;
  return keepReason(row) === null;
}

export { direction };
