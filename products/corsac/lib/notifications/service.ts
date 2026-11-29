import { createNotificationStore } from "@codefox/shared/notifications/store.ts";
import type { Choice } from "@codefox/shared/notifications/preferences.ts";
import { and, eq, inArray, isNull } from "drizzle-orm";
import { mailIsOff } from "@/lib/config/env";
import type { DbOrTx } from "@/lib/db/client";
import { notifications, recipients, users } from "@/lib/db/schema";
import { documentEventNotice } from "@/lib/email/templates";
import { newId } from "@/lib/ids";
import { enqueueJob } from "@/lib/jobs/service";
import { playgroundOn } from "@/lib/playground";
import { type NotifiableEvent, preferenceStore, TOPIC_OF_EVENT } from "./topics";

/**
 * The in-app notification feed (migration 0020) — the third channel beside the
 * transactional email and the customer webhook, the one that reaches the person
 * inside the dashboard.
 *
 * `notifyDocumentEvent` is called INSIDE the lifecycle transition's transaction,
 * right beside `emitWebhookEvent`, so the feed rows commit (or roll back) with
 * the domain write. It fans out to the document's owner plus every active admin
 * and writes one snapshot row each — no join at read time, no per-view access
 * decision. With no eligible users it is a no-op.
 *
 * Each person's choice for the event's topic (migration 0040, ./topics.ts)
 * decides what reaches them: no feed row where they switched the topic off,
 * and a short email, enqueued in the same transaction, where they chose email
 * at once.
 */

export type { NotifiableEvent };

export interface NotifyArgs {
  event: NotifiableEvent;
  doc: { id: string; title: string; ownerId: string | null };
  /** The recipient who signed/declined; omitted for document-level events. */
  actorName?: string | null;
}

/** Owner + every active admin, deduped. The owner may be null on orphaned docs. */
async function recipientUserIds(tx: DbOrTx, ownerId: string | null): Promise<string[]> {
  // The playground tells the owner and nobody else: a member's document is
  // private to them there, admins included (lib/playground.ts).
  if (playgroundOn()) return ownerId ? [ownerId] : [];
  const admins = await tx
    .select({ id: users.id })
    .from(users)
    .where(and(eq(users.role, "admin"), isNull(users.deactivatedAt)));
  const ids = new Set(admins.map((a) => a.id));
  if (ownerId) ids.add(ownerId);
  return [...ids];
}

/** A person the fan-out could email: their id and address. */
export interface MailablePerson {
  id: string;
  email: string;
}

/**
 * Who gets what for one event, from each person's choice. The feed reaches
 * everyone who left the topic on. Email reaches those who chose it at once,
 * except anyone the document's own mail already reaches for these events: the
 * owner (always mailed when someone signs, declines or completes) and every
 * recipient on the document, the actor among them. So nobody is mailed twice,
 * and nobody is mailed about their own action.
 */
export function planFanOut(args: {
  userIds: readonly string[];
  wants: ReadonlyMap<string, Pick<Choice, "inbox" | "email">>;
  people: readonly MailablePerson[];
  ownerId: string | null;
  partyEmails: readonly string[];
}): { inbox: string[]; email: MailablePerson[] } {
  const inbox = args.userIds.filter((id) => args.wants.get(id)?.inbox !== false);
  const parties = new Set(args.partyEmails.map((e) => e.toLowerCase()));
  const email = args.people.filter(
    (p) =>
      args.userIds.includes(p.id) &&
      args.wants.get(p.id)?.email === "now" &&
      p.id !== args.ownerId &&
      !parties.has(p.email.toLowerCase()),
  );
  return { inbox, email };
}

export async function notifyDocumentEvent(tx: DbOrTx, args: NotifyArgs): Promise<void> {
  const userIds = await recipientUserIds(tx, args.doc.ownerId);
  if (userIds.length === 0) return;
  const wants = await preferenceStore.wants(tx, userIds, TOPIC_OF_EVENT[args.event]);
  // Read addresses only when somebody could be mailed: a box that sends no mail enqueues nothing.
  const mailing = !mailIsOff() && userIds.some((id) => id !== args.doc.ownerId && wants.get(id)?.email === "now");
  const people = mailing
    ? await tx
        .select({ id: users.id, email: users.email })
        .from(users)
        .where(and(inArray(users.id, userIds), eq(users.kind, "person")))
    : [];
  const parties = mailing
    ? await tx.select({ email: recipients.email }).from(recipients).where(eq(recipients.documentId, args.doc.id))
    : [];
  const plan = planFanOut({
    userIds,
    wants,
    people,
    ownerId: args.doc.ownerId,
    partyEmails: parties.map((p) => p.email),
  });
  if (plan.inbox.length > 0) {
    await store.write(
      tx,
      plan.inbox.map((userId) => ({
        id: newId("ntf"),
        userId,
        event: args.event,
        documentId: args.doc.id,
        documentTitle: args.doc.title,
        actorName: args.actorName ?? null,
      })),
    );
  }
  for (const person of plan.email) {
    await enqueueJob(tx, "email.send", {
      ...documentEventNotice({ doc: args.doc, to: person.email, event: args.event, actorName: args.actorName }),
    });
  }
}

export type NotificationRow = typeof notifications.$inferSelect;

/** The suite's notification store (`@codefox/shared/notifications/store`) over Corsac's table. */
const store = createNotificationStore({ table: notifications });

/**
 * One user's feed, newest first, keyset-paginated at millisecond precision
 * (same rationale as listDocuments/listWebhookDeliveries: cursors round-trip
 * through JS Dates while Postgres stores microseconds).
 */
export async function listNotifications(
  dbx: DbOrTx,
  userId: string,
  opts: { limit?: number; before?: { createdAt: string; id: string } } = {},
): Promise<NotificationRow[]> {
  return store.list(dbx, userId, opts);
}

/** Unread count for the badge (backed by the partial index). */
export async function unreadCount(dbx: DbOrTx, userId: string): Promise<number> {
  return store.unreadCount(dbx, userId);
}

/**
 * Mark this user's notifications read — a specific set by id, or all of them
 * when `ids` is omitted. Scoped to `userId` so a caller can never mark another
 * user's rows. Returns how many rows flipped.
 */
export async function markRead(dbx: DbOrTx, userId: string, ids?: string[]): Promise<number> {
  return store.markRead(dbx, userId, ids);
}

/**
 * Clear this user's notifications — a specific set by id, or the whole feed
 * when `ids` is omitted. The rows are deleted: they are snapshots written for
 * one reader, nothing else points at them. Scoped to `userId` like `markRead`.
 */
export async function clearNotifications(dbx: DbOrTx, userId: string, ids?: string[]): Promise<number> {
  return store.clear(dbx, userId, ids);
}
