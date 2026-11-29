import { and, eq, isNull, sql as dsql } from "drizzle-orm";
import { fetchFile } from "@codefox/shared/contracts/files.ts";
import {
  libraryToFennecEventSchema,
  renderRoomQuestionTask,
  renderRoomVisitNote,
  type LibraryDocumentSent,
  type LibraryRoomQuestion,
  type LibraryRoomVisit,
} from "@codefox/shared/contracts/library-fennec.ts";
import { parseBusinessInstant } from "@/common/business-days";
import { normalizeEmail } from "@/common/normalize";
import { businessTimeZone, env, features } from "@/config/env";
import type { DbOrTx } from "@/db/client";
import { activities, contacts, deals, documentSends, documents, tasks, users } from "@/db/schema";
import { recordActivity } from "@/modules/activities/service";
import { activeUserIdByEmail } from "@/modules/auth/members";
import { addDocument, addDocumentVersion, markDocumentSent, type Actor } from "@/modules/client-record/documents";
import { queueViewPush } from "@/modules/document-views/push";
import { ROOM_VISIT_EVENT, roomViewKeys } from "@/modules/document-views/read";
import { clientDocumentSettings } from "@/modules/settings/registry";
import { createTask } from "@/modules/tasks/service";

/**
 * What a Library room linked to a deal tells Fennec (phase 2's deal rooms), once the event door has
 * verified and stored it (`app/api/webhooks/library`), on the shared contract:
 *
 * - **A visit** is one timeline entry, updated in place and never two: the old data room's note
 *   (`renderRoomVisitNote`), live while it is read and its summary once it is over, on the deal (and its
 *   contact), in the business time zone. Library sends a snapshot as the visit opens, at most every few
 *   minutes while it is read, and when it ends; a snapshot older than the one the entry holds changes
 *   nothing, and each visit's entries are written in turn (an advisory lock), so two workers never make
 *   two. A note somebody deleted is written again by the next snapshot, as the old room did. A visit on a
 *   deal rings its owner under play 15's own rules (`queueViewPush`), once per invitee per room.
 * - **A question** is one task, due today on the business clock (`renderRoomQuestionTask`), the deal's
 *   owner's to answer.
 * - **A version published to the room** is recorded on the deal only while Fennec keeps its own client
 *   documents: a document for the Library page (found again by its address), the version added to it
 *   (`addDocumentVersion`, which writes nothing for the same content), and one send per invitee on the
 *   `data_room` channel (`markDocumentSent`), each once.
 */

type LibraryOutcome = { processed: true } | { skipped: string };

export async function processLibraryEvent(tx: DbOrTx, payload: Record<string, unknown>, fetchImpl: typeof fetch = fetch): Promise<LibraryOutcome> {
  const event = libraryToFennecEventSchema.parse(payload);
  switch (event.type) {
    case "library.room.visit":
      return recordRoomVisit(tx, event);
    case "library.room.question":
      return recordRoomQuestion(tx, event);
    case "library.document.sent":
      return recordDocumentSent(tx, event, fetchImpl);
  }
}

/** The deal and the contact a room's event is about, where Fennec still has them. */
async function subjectOf(tx: DbOrTx, e: { room: { dealId: string | null }; invitee?: { fennecContactId: string | null } }) {
  const [deal] = e.room.dealId
    ? await tx.select({ id: deals.id, status: deals.status, ownerId: deals.ownerId, companyId: deals.companyId }).from(deals).where(eq(deals.id, e.room.dealId)).limit(1)
    : [];
  const contactKey = e.invitee?.fennecContactId;
  const [contact] = contactKey ? await tx.select({ id: contacts.id }).from(contacts).where(eq(contacts.id, contactKey)).limit(1) : [];
  return { deal: deal ?? null, contactId: contact?.id ?? null };
}

async function recordRoomVisit(tx: DbOrTx, event: LibraryRoomVisit): Promise<LibraryOutcome> {
  const { deal, contactId } = await subjectOf(tx, event);
  if (!deal && !contactId) return { skipped: "no Fennec deal or contact for this room's visitor" };
  const visitId = event.visit.id;
  // One visit's entries are written one after another, so two workers never make two.
  await tx.execute(dsql`SELECT pg_advisory_xact_lock(hashtext(${`library-visit:${visitId}`}))`);
  const [existing] = await tx
    .select({ id: activities.id, payload: activities.payload })
    .from(activities)
    .where(
      and(
        deal ? eq(activities.dealId, deal.id) : eq(activities.contactId, contactId!),
        dsql`${activities.payload}->>'source' = 'library'`,
        dsql`${activities.payload}->>'event' = ${ROOM_VISIT_EVENT}`,
        dsql`${activities.payload}->>'visitId' = ${visitId}`,
      ),
    )
    .limit(1);
  const body = renderRoomVisitNote(event, businessTimeZone());
  const asOf = event.emittedAt;
  if (existing) {
    const held = (existing.payload as { asOf?: unknown } | null)?.asOf;
    if (typeof held === "string" && Date.parse(held) >= Date.parse(asOf)) return { skipped: "an older snapshot of a visit already on the timeline" };
    await tx
      .update(activities)
      .set({ body, payload: dsql`coalesce(${activities.payload}, '{}'::jsonb) || ${JSON.stringify({ asOf, ended: event.visit.endedAt !== null })}::jsonb` })
      .where(eq(activities.id, existing.id));
    return { processed: true };
  }
  const keys = roomViewKeys(event.room.id, event.invitee.id);
  const activityId = await recordActivity(tx, {
    // A note, as the old room wrote it (add_note), with nobody at this company as its author.
    kind: "note",
    subjectType: deal ? "deal" : "contact",
    subjectId: deal ? deal.id : contactId!,
    contactId,
    dealId: deal?.id ?? null,
    title: "Note",
    body,
    participants: [event.invitee.name],
    // When they opened the room, not when the event arrived.
    occurredAt: new Date(event.visit.startedAt),
    payload: {
      source: "library",
      event: ROOM_VISIT_EVENT,
      visitId,
      roomId: event.room.id,
      roomName: event.room.name,
      inviteeId: event.invitee.id,
      asOf,
      ended: event.visit.endedAt !== null,
      ...keys,
    },
  });
  // Only a visit on a deal can ring anybody (play 15), under the same rules as a document view.
  if (deal) await queueViewPush(tx, { activityId, ...keys, dealOpen: deal.status === "open" });
  return { processed: true };
}

/** The deal's owner while they are an active person: whose task an answer is. */
async function ownerOf(tx: DbOrTx, ownerId: string | null): Promise<string | null> {
  if (!ownerId) return null;
  const [u] = await tx.select({ id: users.id }).from(users).where(and(eq(users.id, ownerId), isNull(users.disabledAt), eq(users.kind, "person"))).limit(1);
  return u?.id ?? null;
}

async function recordRoomQuestion(tx: DbOrTx, event: LibraryRoomQuestion): Promise<LibraryOutcome> {
  const { deal, contactId } = await subjectOf(tx, event);
  if (!deal && !contactId) return { skipped: "no Fennec deal or contact for this room's visitor" };
  const task = renderRoomQuestionTask(event, businessTimeZone());
  // The event is taken once by its id; this is the belt to that, for a task somebody already made from it.
  const [made] = await tx
    .select({ id: tasks.id })
    .from(tasks)
    .where(and(deal ? eq(tasks.dealId, deal.id) : eq(tasks.contactId, contactId!), dsql`position(${`Ref ${event.question.ref}.`} in coalesce(${tasks.body}, '')) > 0`))
    .limit(1);
  if (made) return { skipped: "this question's task is already made" };
  await createTask(tx, {
    title: task.title,
    body: task.body,
    contactId,
    dealId: deal?.id ?? null,
    ownerId: await ownerOf(tx, deal?.ownerId ?? null),
    dueAt: parseBusinessInstant(task.dueOn, "close"),
  });
  return { processed: true };
}

/** Who a version's send is credited to: the person who published it, by address, else the deal's owner, else an admin. */
async function actorFor(tx: DbOrTx, event: LibraryDocumentSent, dealOwner: string | null): Promise<Actor | null> {
  const ids = [await activeUserIdByEmail(tx, event.publishedBy?.email ?? ""), await ownerOf(tx, dealOwner)];
  for (const id of ids) {
    if (!id) continue;
    const [u] = await tx.select({ id: users.id, role: users.role }).from(users).where(eq(users.id, id)).limit(1);
    if (u) return { userId: u.id, role: u.role };
  }
  const [admin] = await tx
    .select({ id: users.id, role: users.role })
    .from(users)
    .where(and(eq(users.role, "admin"), isNull(users.disabledAt), eq(users.kind, "person")))
    .orderBy(users.createdAt)
    .limit(1);
  return admin ? { userId: admin.id, role: admin.role } : null;
}

async function recordDocumentSent(tx: DbOrTx, event: LibraryDocumentSent, fetchImpl: typeof fetch): Promise<LibraryOutcome> {
  if (!features.module("documents")) return { skipped: "the documents module is off" };
  if ((await clientDocumentSettings(tx)).clientDocumentsIn === "library") return { skipped: "client documents are kept in Vulpes, which has the version already" };
  const { deal } = await subjectOf(tx, event);
  if (!deal) return { skipped: "the room's deal is not in Fennec" };
  if (!deal.companyId) return { skipped: "the room's deal has no company, so a document has nowhere to be kept" };
  const actor = await actorFor(tx, event, deal.ownerId);
  if (!actor) return { skipped: "nobody active to credit the send to" };

  let content: { text: string } | { bytes: Buffer };
  if ("text" in event.version.content) content = { text: event.version.content.text };
  else {
    const got = await fetchFile({
      ref: event.version.content.file,
      app: "fennec",
      secret: env().LIBRARY_FENNEC_SECRET ?? null,
      origin: env().LIBRARY_ORIGIN ?? null,
      requestedBy: event.publishedBy?.email ?? null,
      fetchImpl,
    });
    // Library unreachable is worth another try; a file it will never give is not.
    if (!got.ok) {
      if (["transport_error", "http_error", "not_configured"].includes(got.code)) throw new Error(`Vulpes' file could not be fetched (${got.code})`);
      return { skipped: `Vulpes would not give the version's file (${got.code})` };
    }
    content = { bytes: Buffer.from(got.bytes) };
  }

  const note = `Published to ${event.room.name} in Vulpes`;
  const [doc] = await tx
    .select({ id: documents.id })
    .from(documents)
    .where(and(eq(documents.companyId, deal.companyId), eq(documents.source, event.page.url), isNull(documents.libraryPageUrl)))
    .limit(1);
  const versionId = doc
    ? (await addDocumentVersion(tx, actor, { documentId: doc.id, ...content, fileName: event.version.fileName, note })).versionId
    : (
        await addDocument(tx, actor, {
          companyId: deal.companyId,
          dealId: deal.id,
          title: event.page.title,
          audience: "client",
          source: event.page.url,
          note,
          ...content,
          fileName: event.version.fileName,
        })
      ).versionId;

  for (const r of event.recipients) {
    const email = normalizeEmail(r.email);
    if (!email) continue;
    const [sent] = await tx
      .select({ id: documentSends.id })
      .from(documentSends)
      .where(and(eq(documentSends.versionId, versionId), eq(documentSends.channel, "data_room"), eq(documentSends.email, email)))
      .limit(1);
    if (sent) continue;
    const [contact] = r.fennecContactId ? await tx.select({ id: contacts.id }).from(contacts).where(eq(contacts.id, r.fennecContactId)).limit(1) : [];
    await markDocumentSent(tx, actor, { versionId, channel: "data_room", contactId: contact?.id ?? null, email, sentAt: event.version.publishedAt });
  }
  return { processed: true };
}
