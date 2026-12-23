import { and, eq, sql } from "drizzle-orm";
import type { Db } from "@/lib/db/client";
import { campaigns, contacts, enrolments, linkBookings, pages } from "@/lib/db/schema";
import type { LinkBookingSource } from "@/lib/db/schema/booking";
import { readBookingRef } from "@/lib/outbound/arctic";
import { campaignTag, recordTouch } from "@/lib/revenue/touches";
import { readBookingSource } from "./links";

/**
 * Keyed by Arctic's id for the booking, so the same event said twice changes nothing. A booking with no reference, or
 * one this server did not sign, is not kept. An outreach email's makes no touch: outreach counts its meetings from
 * the enrolment.
 */

const eventAt = (occurredAt: string): Date => {
  const at = new Date(occurredAt);
  return Number.isNaN(at.getTime()) ? new Date() : at;
};

interface Found {
  contactId: string | null;
  sourceKind: LinkBookingSource;
  sourceId: string;
  campaignId: string | null;
  name: string | null;
}

async function findSource(db: Db, ref: string | null): Promise<Found | null> {
  const enrolmentId = readBookingRef(ref);
  if (enrolmentId) {
    const [e] = await db.select({ sequenceId: enrolments.sequenceId, contactId: enrolments.contactId }).from(enrolments).where(eq(enrolments.id, enrolmentId)).limit(1);
    return e ? { contactId: e.contactId, sourceKind: "sequence", sourceId: e.sequenceId, campaignId: null, name: null } : null;
  }
  const source = readBookingSource(ref);
  if (!source) return null;
  if ("pageId" in source) {
    const [p] = await db.select({ id: pages.id }).from(pages).where(eq(pages.id, source.pageId)).limit(1);
    return p ? { contactId: null, sourceKind: "page", sourceId: p.id, campaignId: null, name: null } : null;
  }
  const [c] = await db.select({ id: campaigns.id, name: campaigns.name, journeyId: campaigns.journeyId }).from(campaigns).where(eq(campaigns.id, source.campaignId)).limit(1);
  const [person] = await db.select({ id: contacts.id }).from(contacts).where(eq(contacts.id, source.contactId)).limit(1);
  // An erased reader's booking is not kept: nothing of theirs is written again.
  if (!c || !person) return null;
  return { contactId: person.id, sourceKind: c.journeyId ? "journey" : "campaign", sourceId: c.journeyId ?? c.id, campaignId: c.id, name: c.name };
}

export async function linkBooked(db: Db, event: { subject?: unknown; data: unknown; occurredAt: string }): Promise<"kept" | "ignored"> {
  const meetingId = (event.subject as { meetingId?: unknown } | undefined)?.meetingId;
  if (typeof meetingId !== "string" || !meetingId || meetingId.length > 200) return "ignored";
  const found = await findSource(db, (event.data as { ref?: string | null }).ref ?? null);
  if (!found) return "ignored";
  const at = eventAt(event.occurredAt);
  return db.transaction(async (tx) => {
    const made = await tx
      .insert(linkBookings)
      .values({ meetingId, contactId: found.contactId, sourceKind: found.sourceKind, sourceId: found.sourceId, campaignId: found.campaignId, bookedAt: at })
      .onConflictDoNothing()
      .returning({ meetingId: linkBookings.meetingId });
    if (!made.length) return "ignored";
    if (found.contactId && found.sourceKind !== "sequence" && found.sourceKind !== "page") {
      await recordTouch(tx, {
        contactId: found.contactId,
        at,
        kind: "booking",
        source: "email",
        medium: "email",
        campaign: campaignTag(found.name ?? ""),
        content: found.sourceId,
        objectKind: found.sourceKind,
        objectId: found.sourceId,
        origin: `booking:${meetingId}`.slice(0, 80),
      });
    }
    return "kept";
  });
}

/**
 * A kept booking moved or cancelled. A cancelled one is never moved again, and an older move never overwrites a newer
 * one. The touch stays, since they did book.
 */
export async function linkBookingChanged(db: Db, event: { subject: unknown; data: unknown; occurredAt: string }, change: "moved" | "cancelled"): Promise<"changed" | "ignored"> {
  const data = event.data as { startsAt?: unknown; by?: unknown };
  const meetingId = (event.subject as { meetingId?: unknown }).meetingId;
  if (typeof meetingId !== "string" || !meetingId) return "ignored";
  const at = eventAt(event.occurredAt);
  const startsAt = typeof data.startsAt === "string" && !Number.isNaN(Date.parse(data.startsAt)) ? new Date(data.startsAt) : null;
  const by = data.by === "guest" || data.by === "host" ? data.by : null;
  if ((change === "moved" && !startsAt) || (change === "cancelled" && !by)) return "ignored";
  const live = and(eq(linkBookings.meetingId, meetingId), sql`${linkBookings.state} <> 'cancelled'`);
  const changed =
    change === "moved"
      ? await db
          .update(linkBookings)
          .set({ state: "moved", startsAt, changedAt: at })
          .where(and(live, sql`(${linkBookings.changedAt} IS NULL OR ${linkBookings.changedAt} < ${at.toISOString()}::timestamptz)`))
          .returning({ meetingId: linkBookings.meetingId })
      : await db.update(linkBookings).set({ state: "cancelled", changedAt: at, cancelledBy: by }).where(live).returning({ meetingId: linkBookings.meetingId });
  return changed.length ? "changed" : "ignored";
}
