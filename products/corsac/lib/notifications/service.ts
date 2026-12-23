import { createInbox, type NoticeMail, type NoticeTone } from "@codefox/shared/notifications/inbox.ts";
import { drizzleRunner } from "@codefox/shared/notifications/inbox-drizzle.ts";
import { and, eq, inArray, isNull } from "drizzle-orm";
import { mailIsOff } from "@/lib/config/env";
import type { DbOrTx } from "@/lib/db/client";
import { recipients, users } from "@/lib/db/schema";
import { inboxNotice } from "@/lib/email/templates";
import { enqueueJob } from "@/lib/jobs/service";
import { playgroundOn } from "@/lib/playground";
import { type NotifiableEvent, TOPIC_OF_EVENT, TOPICS } from "./topics";

/**
 * `notifyDocumentEvent` must be called inside the lifecycle transition's transaction, so the notices and any
 * email commit or roll back with it. It tells the document's owner and every active admin, each by their own
 * choice for the topic.
 */

export type { NotifiableEvent };

/** Whether mail can be sent is read per call. */
export const inbox = createInbox({
  topics: TOPICS,
  get mail() {
    return !mailIsOff();
  },
});

export const conn = (dbx: DbOrTx) => drizzleRunner(dbx);

const SAY: Record<NotifiableEvent, { tone: NoticeTone; title: (who: string, doc: string) => string }> = {
  "recipient.signed": { tone: "accent", title: (who, doc) => `${who} signed ${doc}` },
  "recipient.declined": { tone: "danger", title: (who, doc) => `${who} declined to sign ${doc}` },
  "document.completed": { tone: "success", title: (_who, doc) => `${doc} is complete. Everyone has signed.` },
  "document.expired": { tone: "warning", title: (_who, doc) => `${doc} expired before everyone signed.` },
};

export function noticeFor(event: NotifiableEvent, doc: { id: string; title: string }, actorName?: string | null) {
  const say = SAY[event];
  return {
    topic: TOPIC_OF_EVENT[event].id,
    title: say.title(actorName ?? "Someone", doc.title),
    tone: say.tone,
    href: `/documents/${doc.id}`,
    actorName: actorName ?? null,
  };
}

interface NotifyArgs {
  event: NotifiableEvent;
  doc: { id: string; title: string; ownerId: string | null };
  /** Omitted for document-level events. */
  actorName?: string | null;
}

/** Deduped. The owner may be null on orphaned documents. */
async function recipientUserIds(tx: DbOrTx, ownerId: string | null): Promise<string[]> {
  // The playground tells the owner and nobody else: a member's document is private there, from admins too.
  if (playgroundOn()) return ownerId ? [ownerId] : [];
  const admins = await tx
    .select({ id: users.id })
    .from(users)
    .where(and(eq(users.role, "admin"), isNull(users.deactivatedAt)));
  const ids = new Set(admins.map((a) => a.id));
  if (ownerId) ids.add(ownerId);
  return [...ids];
}

/**
 * Left out: the owner and every recipient on the document, whom the document's own mail already reaches, so
 * nobody is mailed twice or about their own action. A box that sends no mail enqueues nothing.
 */
async function mailChosen(tx: DbOrTx, doc: NotifyArgs["doc"], mails: NoticeMail[]): Promise<void> {
  const ids = mails.map((m) => m.userId).filter((id) => id !== doc.ownerId);
  if (mailIsOff() || ids.length === 0) return;
  const [people, parties] = await Promise.all([
    tx
      .select({ id: users.id, email: users.email })
      .from(users)
      .where(and(inArray(users.id, ids), eq(users.kind, "person"))),
    tx.select({ email: recipients.email }).from(recipients).where(eq(recipients.documentId, doc.id)),
  ]);
  const party = new Set(parties.map((p) => p.email.toLowerCase()));
  for (const person of people) {
    if (party.has(person.email.toLowerCase())) continue;
    const { notice } = mails.find((m) => m.userId === person.id)!;
    await enqueueJob(tx, "email.send", { ...inboxNotice({ to: person.email, notice }), documentId: doc.id });
  }
}

export async function notifyDocumentEvent(tx: DbOrTx, args: NotifyArgs): Promise<void> {
  // Its own inbox for this call: the mail rule needs this document and this transaction.
  const writer = createInbox({ topics: TOPICS, deliver: (_conn, mails) => mailChosen(tx, args.doc, mails) });
  await writer.notify(conn(tx), { to: await recipientUserIds(tx, args.doc.ownerId), ...noticeFor(args.event, args.doc, args.actorName) });
}
