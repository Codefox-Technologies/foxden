import { and, desc, eq, gte, lte, or, sql as dsql } from "drizzle-orm";
import type { DbOrTx } from "@/db/client";
import { activities, deals, users } from "@/db/schema";
import { touchesTestRecord } from "@/modules/test-records/service";
import { getSettings } from "@/modules/settings/registry";

/** Read back off the timeline, which is the only place views are kept. */
export interface DocumentView {
  activityId: string;
  /** Corsac's own timestamp, never the delivery's. */
  viewedAt: Date;
  title: string;
  documentTitle: string;
  who: string | null;
  corsacDocumentId: string;
  corsacRecipientId: string;
  /** `nda` / `sow` when it is paper Fennec drew, else null. */
  paperKind: string | null;
  contactId: string | null;
  deal: { id: string; title: string; status: string; ownerId: string | null; ownerName: string | null } | null;
  /** What happened to the pop-up; null until one was decided. */
  push: string | null;
}

const VIEW_EVENT = "recipient.viewed";

/** The measure's whole window, not a page of it. */
export const VIEWS_CEILING = 10_000;

function isViewRow() {
  return and(
    eq(activities.kind, "system"),
    dsql`${activities.payload}->>'source' = 'corsac'`,
    dsql`${activities.payload}->>'event' = ${VIEW_EVENT}`,
  );
}

/** A Library room's visit on the deal's timeline: one note per visit. */
export const ROOM_VISIT_EVENT = "room.visit";

export function isRoomVisitRow() {
  return and(
    eq(activities.kind, "note"),
    dsql`${activities.payload}->>'source' = 'library'`,
    dsql`${activities.payload}->>'event' = ${ROOM_VISIT_EVENT}`,
  );
}

/**
 * A document's first open, and a room's visit. The list and the measure stay on documents (`isViewRow`): a
 * visit has no signature to wait for.
 */
export function isRingingRow() {
  return or(isViewRow(), isRoomVisitRow())!;
}

/**
 * The once-ever key: a document and its recipient, or a room and its invitee, so a room rings once per
 * invitee.
 */
export function roomViewKeys(roomId: string, inviteeId: string): { documentId: string; recipientId: string } {
  return { documentId: `room:${roomId}`, recipientId: `invitee:${inviteeId}` };
}

/** A room's key, which no Corsac document id can be. */
export const isRoomKey = (documentId: string) => documentId.startsWith("room:");

/** The key's two halves as a ringing row carries them: Corsac's ids, or a room visit's own. */
export function viewKeysOf(payload: unknown): { documentId: string; recipientId: string } {
  const p = (payload ?? {}) as Record<string, unknown>;
  const text = (v: unknown) => (typeof v === "string" && v ? v : null);
  return { documentId: text(p.corsacDocumentId) ?? text(p.documentId) ?? "", recipientId: text(p.corsacRecipientId) ?? text(p.recipientId) ?? "" };
}

/**
 * No index on the payload keys: the time window (and the deal index, when given) is the filter. If that
 * gets slow, add an expression index on `payload->>'event'`, not a second table.
 */
export async function listDocumentViews(
  db: DbOrTx,
  opts: {
    days?: number;
    dealId?: string;
    limit?: number;
    offset?: number;
    now?: Date;
    /** Leave out views by a test record's person or on a test deal: the measure's reading, not the list's. */
    withoutTest?: boolean;
  } = {},
): Promise<DocumentView[]> {
  const now = opts.now ?? new Date();
  // The team's window when none is asked for (`document_view_windows`).
  const days = opts.days ?? (await getSettings(db)).documentViewWindows.days;
  const since = new Date(now.getTime() - days * 86_400_000);
  const rows = await db
    .select({
      activityId: activities.id,
      viewedAt: activities.occurredAt,
      title: activities.title,
      participants: activities.participants,
      payload: activities.payload,
      contactId: activities.contactId,
      dealId: deals.id,
      dealTitle: deals.title,
      dealStatus: deals.status,
      ownerId: deals.ownerId,
      ownerName: users.name,
    })
    .from(activities)
    .leftJoin(deals, eq(deals.id, activities.dealId))
    .leftJoin(users, eq(users.id, deals.ownerId))
    .where(
      and(
        isViewRow(),
        gte(activities.occurredAt, since),
        lte(activities.occurredAt, now),
        opts.dealId ? eq(activities.dealId, opts.dealId) : undefined,
        opts.withoutTest ? dsql`NOT ${touchesTestRecord(activities.contactId, activities.dealId)}` : undefined,
      ),
    )
    .orderBy(desc(activities.occurredAt), desc(activities.id))
    .limit(Math.min(Math.max(opts.limit ?? 100, 1), VIEWS_CEILING))
    .offset(Math.max(opts.offset ?? 0, 0));

  return rows.map((r) => {
    const p = (r.payload ?? {}) as Record<string, unknown>;
    const text = (v: unknown) => (typeof v === "string" && v ? v : null);
    return {
      activityId: r.activityId,
      viewedAt: r.viewedAt,
      title: r.title,
      documentTitle: text(p.documentTitle) ?? r.title,
      who: r.participants?.[0] ?? null,
      corsacDocumentId: text(p.corsacDocumentId) ?? "",
      corsacRecipientId: text(p.corsacRecipientId) ?? "",
      paperKind: text(p.paperKind),
      contactId: r.contactId,
      deal: r.dealId
        ? {
            id: r.dealId,
            title: r.dealTitle ?? "",
            status: r.dealStatus ?? "open",
            ownerId: r.ownerId,
            ownerName: r.ownerName,
          }
        : null,
      push: text(p.push),
    };
  });
}
