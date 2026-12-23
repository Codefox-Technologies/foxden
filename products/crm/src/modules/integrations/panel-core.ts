import { and, eq } from "drizzle-orm";
import { newId } from "@/common/ids";
import { normalizeEmail } from "@/common/normalize";
import { db, type DbOrTx } from "@/db/client";
import { activities, contacts, deals, googleSyncedItems, leads } from "@/db/schema";
import { recordActivity } from "@/modules/activities/service";
import {
  contactPeople,
  dealPeople,
  leadPeople,
  peopleForSubject,
} from "@/modules/integrations/google/service";
import type {
  CalendarEvent,
  GooglePerson,
  MessagePage,
  RelationshipSignals,
  SearchEventsOpts,
  SearchMessagesOpts,
} from "@/modules/integrations/google/types";
import { mailDirection } from "@/modules/integrations/google/draft-retraction";
import { moveLeadForSyncedEmail, teamSenders } from "@/modules/leads/outreach";

/**
 * One implementation for every mailbox provider, with no Next.js in the way: the routes in
 * `panel-routes.ts` and the mailbox MCP tools both call these.
 */
export interface PanelProvider {
  /** Mock counts. */
  enabled(): boolean;
  /** The 503 body when it is not. */
  offError: string;
  searchMessages(tx: DbOrTx, userId: string, opts: SearchMessagesOpts): Promise<MessagePage>;
  searchEvents(tx: DbOrTx, userId: string, opts: SearchEventsOpts): Promise<CalendarEvent[]>;
  relationshipSignals(tx: DbOrTx, userId: string, subjectKey: string, people: GooglePerson[]): Promise<RelationshipSignals>;
  /** The mock has no directory. */
  hasDirectory(): boolean;
  importContactPhotos(tx: DbOrTx, userId: string): Promise<number>;
  /** The provider's "this person has not connected" error. */
  isNotConnected(err: unknown): boolean;
  /** `payload.source` of a hand import, and how its lead move reads. */
  importSource: string;
  importCause: string;
  /** Ledger key prefix for a message with no Message-ID, and the payload field of its own id. */
  idPrefix: string;
  messageIdField: string;
}

/** Exactly one of the three. */
interface PanelSubject {
  dealId?: string | null;
  leadId?: string | null;
  contactId?: string | null;
}

export interface PanelAnswer {
  status: number;
  body: Record<string, unknown>;
}

const NOT_CONNECTED: PanelAnswer = { status: 409, body: { error: "not_connected" } };
const NO_SUBJECT: PanelAnswer = { status: 400, body: { error: "dealId, leadId or contactId required" } };

/** Newest first, 25 a page. */
export async function panelMessages(p: PanelProvider, userId: string, subject: PanelSubject, opts: { query?: string | null; skip?: number }): Promise<PanelAnswer> {
  if (!p.enabled()) return { status: 503, body: { error: p.offError } };
  try {
    const resolved = await peopleForSubject(db, { dealId: subject.dealId ?? null, leadId: subject.leadId ?? null, contactId: subject.contactId ?? null });
    if (!resolved) return NO_SUBJECT;
    if (resolved.people.length === 0) return { status: 200, body: { items: [], hasMore: false } };
    const page = await p.searchMessages(db, userId, { people: resolved.people, query: opts.query ?? null, skip: Math.max(0, opts.skip ?? 0), limit: 25 });
    return { status: 200, body: page as unknown as Record<string, unknown> };
  } catch (err) {
    if (p.isNotConnected(err)) return NOT_CONNECTED;
    throw err;
  }
}

export async function panelEvents(p: PanelProvider, userId: string, subject: PanelSubject): Promise<PanelAnswer> {
  if (!p.enabled()) return { status: 503, body: { error: p.offError } };
  try {
    const resolved = await peopleForSubject(db, { dealId: subject.dealId ?? null, leadId: subject.leadId ?? null, contactId: subject.contactId ?? null });
    if (!resolved) return NO_SUBJECT;
    if (resolved.people.length === 0) return { status: 200, body: { items: [] } };
    const events = await p.searchEvents(db, userId, { people: resolved.people, daysBack: 0, daysAhead: 30, limit: 5 });
    return { status: 200, body: { items: events } };
  } catch (err) {
    if (p.isNotConnected(err)) return NOT_CONNECTED;
    throw err;
  }
}

export async function panelSignals(p: PanelProvider, userId: string, subject: PanelSubject): Promise<PanelAnswer> {
  if (!p.enabled()) return { status: 503, body: { error: p.offError } };
  try {
    const resolved = await peopleForSubject(db, { dealId: subject.dealId ?? null, leadId: subject.leadId ?? null, contactId: subject.contactId ?? null });
    if (!resolved) return NO_SUBJECT;
    if (resolved.people.length === 0) return { status: 200, body: { signals: null } };
    const signals = await p.relationshipSignals(db, userId, resolved.subjectKey, resolved.people);
    return { status: 200, body: { signals } };
  } catch (err) {
    if (p.isNotConnected(err)) return NOT_CONNECTED;
    throw err;
  }
}

/**
 * The message is re-fetched server-side, never trusted from the caller. Imports share the
 * `google_synced_items` ledger with the background sync, keyed on the RFC Message-ID, so a message is
 * never duplicated: a deal import of one already there just links the entry to the deal.
 */
export async function panelImport(
  p: PanelProvider,
  userId: string,
  input: { dealId?: string; leadId?: string; contactId?: string; messageId: string },
): Promise<PanelAnswer> {
  if (!p.enabled()) return { status: 503, body: { error: p.offError } };
  const { dealId, leadId, contactId, messageId } = input;
  if (!dealId && !leadId && !contactId) return NO_SUBJECT;
  // A deal, a lead's contact, or a contact directly. `people` scopes the server-side message lookup.
  let subject: { contactId: string; dealId: string | null };
  let people;
  if (dealId) {
    const deal = (await db.select().from(deals).where(eq(deals.id, dealId)).limit(1))[0];
    if (!deal) return { status: 404, body: { error: "deal not found" } };
    subject = { contactId: deal.contactId, dealId };
    people = await dealPeople(db, dealId);
  } else if (leadId) {
    const lead = (
      await db.select({ contactId: leads.contactId }).from(leads).where(eq(leads.id, leadId)).limit(1)
    )[0];
    if (!lead) return { status: 404, body: { error: "lead not found" } };
    subject = { contactId: lead.contactId, dealId: null };
    people = await leadPeople(db, leadId);
  } else {
    subject = { contactId: contactId!, dealId: null };
    people = await contactPeople(db, contactId!);
    if (people.length === 0) {
      return { status: 404, body: { error: "contact not found" } };
    }
  }

  try {
    let message = null;
    for (let skip = 0; skip <= 75 && !message; skip += 25) {
      const page = await p.searchMessages(db, userId, { people, skip, limit: 25 });
      message = page.items.find((m) => m.id === messageId) ?? null;
      if (!page.hasMore) break;
    }
    if (!message) return { status: 404, body: { error: "message not found" } };

    // The ledger key the auto-sync uses: claim it so the two writers can't double-post the same email.
    const externalId = message.messageIdHeader ?? `${p.idPrefix}:${message.id}`;
    const team = await teamSenders(db);
    const direction = mailDirection(message.from.email, null, team);
    const sender = normalizeEmail(message.from.email);
    const result = await db.transaction(async (tx) => {
      const [claimed] = await tx
        .insert(googleSyncedItems)
        .values({
          id: newId("gsi"),
          userId: userId,
          itemKind: "email",
          externalId,
          contactId: subject.contactId,
          fingerprint: null,
        })
        .onConflictDoNothing({
          target: [googleSyncedItems.itemKind, googleSyncedItems.externalId, googleSyncedItems.contactId],
        })
        .returning({ id: googleSyncedItems.id });

      let ledgerId = claimed?.id ?? null;

      if (!claimed) {
        const [row] = await tx
          .select({ id: googleSyncedItems.id, activityId: googleSyncedItems.activityId })
          .from(googleSyncedItems)
          .where(
            and(
              eq(googleSyncedItems.itemKind, "email"),
              eq(googleSyncedItems.externalId, externalId),
              eq(googleSyncedItems.contactId, subject.contactId),
            ),
          )
          .limit(1);
        ledgerId = row?.id ?? null;

        if (row?.activityId) {
          // Already on this contact's timeline: don't write a twin; a deal import just links it to the deal.
          if (subject.dealId) {
            await tx.update(activities).set({ dealId: subject.dealId }).where(eq(activities.id, row.activityId));
          }
          return { activityId: row.activityId, duplicate: true };
        }

        // A ledger row with no activity is a TOMBSTONE, not a duplicate: it stops the BACKGROUND sync re-writing
        // it (`shouldRerecord`). A person pressing Import may undo it, so record against that row.
        if (row === undefined) {
          // Neither claimed nor found: another request took the row and rolled back in between. Nothing to attach
          // to.
          return { activityId: null, duplicate: true };
        }
      }

      const activityId = await recordActivity(tx, {
        kind: "note",
        subjectType: subject.dealId ? "deal" : "contact",
        subjectId: subject.dealId ?? subject.contactId,
        contactId: subject.contactId,
        dealId: subject.dealId,
        actorUserId: userId,
        title: `Email — ${message!.subject}`,
        body: message!.body.slice(0, 10_000) || message!.snippet,
        participants: [message!.from.email ?? "", ...message!.to.map((m) => m.email ?? "")].filter(Boolean),
        occurredAt: new Date(message!.receivedAt),
        payload: {
          source: p.importSource,
          [p.messageIdField]: message!.id,
          messageIdHeader: message!.messageIdHeader ?? null,
          webLink: message!.webLink ?? null,
          // The keys the background sync writes, so the funnel reads both kinds of mail note alike.
          ...(direction ? { direction } : {}),
          autoReply: message!.autoReply === true,
        },
      });
      // The import claims the key the sync would have, so the sync will never record this message: it moves the
      // lead here, as the sync would.
      const [person] = await tx
        .select({ email: contacts.email })
        .from(contacts)
        .where(eq(contacts.id, subject.contactId))
        .limit(1);
      await moveLeadForSyncedEmail(tx, {
        contactId: subject.contactId,
        activityId,
        at: new Date(message!.receivedAt),
        senderUserId:
          direction === "outbound" ? (team.get(message!.from.email!.trim().toLowerCase()) ?? userId) : null,
        direction,
        fromContact: sender !== null && normalizeEmail(person?.email) === sender,
        autoReply: message!.autoReply === true,
        cause: p.importCause,
        source: p.importSource,
      });
      if (ledgerId) {
        await tx.update(googleSyncedItems).set({ activityId }).where(eq(googleSyncedItems.id, ledgerId));
      }
      return { activityId, duplicate: false };
    });
    return { status: 200, body: { ok: true, activityId: result.activityId, duplicate: result.duplicate } };
  } catch (err) {
    if (p.isNotConnected(err)) return NOT_CONNECTED;
    throw err;
  }
}
