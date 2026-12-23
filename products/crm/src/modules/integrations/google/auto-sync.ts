import { and, asc, eq, inArray, isNull, ne, notInArray, sql } from "drizzle-orm";
import { newId } from "@/common/ids";
import { normalizeEmail } from "@/common/normalize";
import { db, type DbOrTx } from "@/db/client";
import { allowedEmailDomains, env, features } from "@/config/env";
import { activities, contacts, googleConnections, googleSyncedItems, users } from "@/db/schema";
import { recordActivity } from "@/modules/activities/service";
import { ARCTIC_BOOKING_SOURCE, CALENDAR_SYNC_SOURCES, PLANNED_MEETING_SOURCES, sqlList } from "@/modules/activities/sources";
import { fillGrowthEmail } from "@/modules/capture/growth-outreach";
import { arcticCalendarMode, calendarsFromArctic, compareCalendars, copyToArctic, goneInArctic } from "@/modules/integrations/arctic/calendars";
import { connectionKey, getAccessToken } from "./connection";
import { mailDirection } from "./draft-retraction";
import {
  backfillQueries,
  eventResponses,
  incrementalQueries,
  matchEvent,
  matchMessage,
  shouldRerecord,
} from "./auto-sync-core";
import { calendarSearchEvents, gmailSearchAll } from "./google-api";
import type { CalendarEvent, GmailMessage, SearchEventsOpts } from "./types";
import {
  CALENDAR_SOURCE,
  isRefusal,
  mayReconsider,
  refuseMove,
} from "@/modules/leads/calendar-status";
import { bookFromCalendar, suggestCancelled } from "@/modules/meetings/service";
import { raiseRebookTask, type RebookReason } from "@/modules/leads/rebook";
import { moveLeadForSyncedEmail, teamSenders } from "@/modules/leads/outreach";
import {
  beginMeetingMoves,
  moveLeadForMeeting,
  type MeetingMoveRun,
} from "@/modules/leads/meeting-moves";
import { STAGE_KEY } from "@/modules/leads/stage-roles";

/**
 * Background Gmail + Calendar sync (Bastian: "emails are not pulling through
 * onto the CRM"). For every connected rep, every worker tick: pull the recent
 * mailbox window and the calendar window, keep ONLY items involving known CRM
 * contacts, and persist them as timeline activities — same shape as the
 * panel's manual Gmail import, so they render identically. Internal chatter
 * (contacts on our own Workspace domains) is never synced.
 *
 * Dedup lives in google_synced_items keyed by (kind, external_id, contact_id)
 * where external_id is the RFC Message-ID header for mail (stable across
 * mailboxes — two connected reps on one thread still yield one entry) and the
 * event id for calendar. A rescheduled event updates its activity in place.
 *
 * The brain is provider-neutral (FNC-530): everything below reads a mailbox
 * and a calendar through a `SyncProvider`, and Gmail (`googleSync`, the
 * default) and Outlook (`integrations/microsoft/sync.ts`) are its two
 * fetchers. Same ledger, same matching, same tick budget, same lead moves; what
 * differs is the query language, the paging, and the `payload.source` each
 * writes.
 */

/** One connected mailbox, as the tick reads it. */
export interface SyncConnection {
  userId: string;
  userName: string | null;
  /** Who they are in the suite, and which mailbox they connected here. */
  userEmail: string;
  accountEmail: string | null;
  autoSyncAt: Date | null;
  backfillCursor: number | null;
  backfillStartedAt: Date | null;
}

/** The bookkeeping a tick writes back on a connection row. */
export type SyncProgress = Partial<{
  autoSyncAt: Date;
  autoSyncNote: string | null;
  backfillCursor: number | null;
  backfillStartedAt: Date | null;
}>;

/**
 * A mailbox and calendar the brain can read. `Q` is the provider's own query
 * (a Gmail search string, a Graph query object), built and narrowed only by the
 * provider, so the brain never parses one.
 */
export interface SyncProvider<Q> {
  id: "google" | "microsoft";
  /** `payload.source` of a synced mail note and of a meeting stub. */
  mailSource: string;
  eventSource: string;
  /** How a lead move a synced mail made reads in its history. */
  mailCause: string;
  /** Prefix for the ledger key of a message with no Message-ID. */
  idPrefix: string;
  /** The payload field holding the provider's own message id. */
  messageIdField: string;
  /** Whether the background sync runs at all (a real provider, not sign-in only). */
  live(): boolean;
  /** Connected mailboxes of enabled users. */
  connections(): Promise<SyncConnection[]>;
  saveProgress(userId: string, progress: SyncProgress): Promise<void>;
  token(userId: string): Promise<{ accessToken: string; accountEmail: string | null }>;
  /** The provider's app people connect with here, and the key of one connection, for a copy of it. */
  clientId(): string | null;
  key(userId: string): Promise<{ refreshToken: string; scopes: string[] }>;
  backfillQueries(contactEmails: string[]): Q[];
  incrementalQueries(contactEmails: string[], lastSyncAt: Date, now: Date): { queries: Q[]; until: Date };
  searchAll(accessToken: string, accountEmail: string | null, query: Q): Promise<{ items: GmailMessage[]; truncated: boolean }>;
  /** The same query limited to mail no newer than `oldestMs`. */
  olderThan(query: Q, oldestMs: number): Q;
  listEvents(accessToken: string, opts: SearchEventsOpts): Promise<CalendarEvent[]>;
  /**
   * For a calendar with no deletion tombstones (Graph): which synced events,
   * keyed under `prefix`, are now gone from the mailbox. Google's
   * `showDeleted` reports them in the list instead, so it has none.
   */
  eventsGone?: { prefix: string; check(accessToken: string, ids: string[]): Promise<Set<string>> };
}

/** Gmail and Google Calendar. */
const googleSync: SyncProvider<string> = {
  id: "google",
  mailSource: "gmail-sync",
  eventSource: "gcal-sync",
  mailCause: "Gmail sync",
  idPrefix: "gmail",
  messageIdField: "gmailMessageId",
  // Real provider only: mock mode serves the panel, not background writes.
  // Not under sign-in only either: a connection stored before the switch still
  // holds a grant that reads mail, and the switch is the promise that nothing does.
  live: () => env().GOOGLE_PROVIDER === "google" && !features.googleSignInOnly(),
  // Off-boarded (disabled) reps keep their stored refresh token; never keep
  // reading a disabled account's mailbox (the engagement rollup job's
  // `isNull(users.disabledAt)` guard, mirrored).
  connections: () =>
    db
      .select({
        userId: googleConnections.userId,
        userName: users.name,
        userEmail: users.email,
        accountEmail: googleConnections.accountEmail,
        autoSyncAt: googleConnections.autoSyncAt,
        backfillCursor: googleConnections.backfillCursor,
        backfillStartedAt: googleConnections.backfillStartedAt,
      })
      .from(googleConnections)
      .innerJoin(users, eq(users.id, googleConnections.userId))
      .where(isNull(users.disabledAt)),
  saveProgress: async (userId, progress) => {
    await db
      .update(googleConnections)
      .set({ ...progress, updatedAt: new Date() })
      .where(eq(googleConnections.userId, userId));
  },
  token: (userId) => getAccessToken(db, userId),
  clientId: () => env().GOOGLE_CLIENT_ID ?? null,
  key: (userId) => connectionKey(db, userId),
  backfillQueries: (emails) => backfillQueries(emails),
  incrementalQueries: (emails, lastSyncAt, now) => incrementalQueries(emails, lastSyncAt, now),
  searchAll: (accessToken, accountEmail, query) => gmailSearchAll(accessToken, accountEmail, query),
  olderThan: (query, oldestMs) => `${query} before:${Math.floor(oldestMs / 1000)}`, // older slice; ledger dedups the 1s overlap
  listEvents: (accessToken, opts) => calendarSearchEvents(accessToken, opts),
};

/** Every calendar sync's own stubs, as a SQL list: a stub is never evidence that a meeting happened. */
const CALENDAR_STUBS = sqlList(CALENDAR_SYNC_SOURCES);

const EMAIL_BODY_CAP = 10_000;
const EVENT_DAYS_BACK = 14;
// Upcoming meetings (up to +60d) are synced onto the timeline too. A booking
// cancelled before it happens is reconciled away via showDeleted below, so it
// no longer strands a future-dated phantom entry.
const EVENT_DAYS_AHEAD = 60;
// ponytail: one tick's wall-clock budget. The deployed worker is a single serial
// container, so an unbounded first-run backfill of every rep would head-of-line
// block the whole outbox. Unfinished reps just resume next tick (the ledger makes
// re-draining idempotent); add a per-chunk cursor if re-draining ever costs too much.
const TICK_BUDGET_MS = 90_000;
/** How many events missing from Arctic's answer it is asked about in one tick. */
const MISSING_PER_TICK = 200;

const EMPTY_RESPONSES = new Map<string, never>();

/**
 * "Meeting — Discovery call" is a timeline title; the task and the discovery
 * rule want the meeting's own. Null when there is no stub left to read, or its
 * title names nothing.
 */
function stripMeetingPrefix(title: string | undefined): string | null {
  return title?.replace(/^Meeting — /, "") || null;
}

/** Non-archived contacts with an email, EXCLUDING our own Workspace domains —
 * colleagues exist as CRM contacts, but internal mail is not correspondence. */
export async function syncableContacts(): Promise<Map<string, string>> {
  const internal = new Set(allowedEmailDomains());
  const rows = await db
    .select({ id: contacts.id, email: contacts.email })
    .from(contacts)
    .where(isNull(contacts.archivedAt))
    // Deterministic, and oldest first: the first-run backfill resumes by chunk
    // index, so the order has to be the same next tick — and a contact added
    // mid-backfill has to append at the end rather than shift a chunk the
    // cursor has already passed. (That new contact gets its own history from
    // the google.backfill_contact job regardless.)
    .orderBy(asc(contacts.createdAt), asc(contacts.id));
  const map = new Map<string, string>();
  for (const r of rows) {
    // normalizeEmail also rejects junk (spaces, a missing @) that would
    // otherwise be interpolated raw into the Gmail backfill query and mangle it.
    // It does NOT reject braces; `gmailPeopleGroup` does, for every path that
    // builds a people group — including the panel/signal ones, which reach
    // `contacts.email` without passing through here at all.
    const email = normalizeEmail(r.email);
    if (!email) continue;
    const domain = email.split("@")[1] ?? "";
    if (internal.has(domain)) continue;
    map.set(email, r.id);
  }
  return map;
}

/**
 * Claim (kind, externalId, contactId) in the ledger and write the activity in
 * ONE transaction — a crash can't strand a ledger row without its timeline
 * entry.
 *
 * The two halves of the answer are NOT the same question, and play 19 is why
 * they became two fields. `recorded` is "an activity was written", which is
 * also true when a stub Arctic had suppressed is being resurrected. `claimed`
 * is "this ledger row is new", which licenses a stage move: a rep who corrects
 * a status by hand must not be overruled by the next ten-minute tick re-reading
 * the same event. It is not the ONLY licence — a row claimed while
 * `calendar_lead_status` was off has never been offered to the stage machine,
 * and `stillOwedALook` gives it its turn — but stamping `stage_seen_at` is what
 * makes the correction final either way.
 */
async function claimAndRecord(
  userId: string,
  itemKind: "email" | "event",
  externalId: string,
  contactId: string,
  fingerprint: string | null,
  activity: Parameters<typeof recordActivity>[1],
  /** Run in the same transaction when the row is new and its activity written. */
  onClaimed?: (tx: DbOrTx, activityId: string) => Promise<unknown>,
  /** Run in the same transaction when the item is on the timeline already, with the entry it has. */
  onKnown?: (tx: DbOrTx, activityId: string) => Promise<unknown>,
): Promise<{ claimed: boolean; recorded: boolean }> {
  return db.transaction(async (tx) => {
    const rows = await tx
      .insert(googleSyncedItems)
      .values({ id: newId("gsi"), userId, itemKind, externalId, contactId, fingerprint })
      .onConflictDoNothing({
        target: [
          googleSyncedItems.itemKind,
          googleSyncedItems.externalId,
          googleSyncedItems.contactId,
        ],
      })
      .returning({ id: googleSyncedItems.id });
    let ledgerId = rows[0]?.id;
    const claimed = ledgerId !== undefined;
    if (!ledgerId) {
      // The row already exists. Normally that means it's synced (by any rep's
      // mailbox) — skip. The one exception is a calendar stub that Arctic
      // suppressed by nulling activityId: if Arctic's richer meeting has since
      // been deleted, the event now has NO timeline entry at all, so the stub is
      // re-created rather than the meeting being lost. `shouldRerecord` is where
      // that "events only" rule lives — an email with a null activityId is a
      // retraction, not a gap.
      const [existing] = await tx
        .select({ id: googleSyncedItems.id, activityId: googleSyncedItems.activityId })
        .from(googleSyncedItems)
        .where(
          and(
            eq(googleSyncedItems.itemKind, itemKind),
            eq(googleSyncedItems.externalId, externalId),
            eq(googleSyncedItems.contactId, contactId),
          ),
        )
        .limit(1);
      if (!existing || !shouldRerecord(itemKind, existing.activityId)) {
        if (existing?.activityId && onKnown) await onKnown(tx, existing.activityId);
        return { claimed, recorded: false };
      }
      ledgerId = existing.id;
    }
    const activityId = await recordActivity(tx, activity);
    await tx
      .update(googleSyncedItems)
      .set({ activityId })
      .where(eq(googleSyncedItems.id, ledgerId));
    if (claimed && onClaimed) await onClaimed(tx, activityId);
    return { claimed, recorded: true };
  });
}

/**
 * One message onto one contact's timeline. Its direction (sent by anyone on
 * the team is outbound, `mailDirection`) and whether it is an automatic reply
 * are stored on the note, and the first time it is recorded it may move the
 * contact's lead (`moveLeadForSyncedEmail`): sent by the team is an outreach
 * attempt, from the person's own address a reply. The ledger keeps the first
 * mailbox to read a message, so the direction must not depend on which one
 * that was: a rep who copied a colleague still sent it.
 */
async function persistEmail(
  p: SyncProvider<unknown>,
  userId: string,
  msg: GmailMessage,
  contactId: string,
  accountEmail: string | null,
  /** The contact the sender's address belongs to, if any. */
  senderContactId: string | undefined,
  /** Every address the team sends from (`teamSenders`). */
  team: ReadonlyMap<string, string>,
): Promise<boolean> {
  // Message-ID header dedups across mailboxes; Gmail's per-mailbox id is
  // the fallback when a message somehow carries none.
  const externalId = msg.messageIdHeader ?? `${p.idPrefix}:${msg.id}`;
  const direction = mailDirection(msg.from.email, accountEmail, team);
  const senderUserId = direction === "outbound" ? (team.get(msg.from.email!.trim().toLowerCase()) ?? userId) : null;
  const autoReply = msg.autoReply === true;
  const at = new Date(msg.receivedAt);
  const body = msg.body.slice(0, EMAIL_BODY_CAP) || msg.snippet;
  const participants = [msg.from.email ?? "", ...msg.to.map((p) => p.email ?? "")].filter(Boolean);
  const { recorded } = await claimAndRecord(userId, "email", externalId, contactId, null, {
    kind: "note",
    subjectType: "contact",
    subjectId: contactId,
    contactId,
    actorUserId: userId,
    title: `Email — ${msg.subject}`,
    body,
    participants,
    occurredAt: at,
    payload: {
      source: p.mailSource,
      [p.messageIdField]: msg.id,
      messageIdHeader: msg.messageIdHeader ?? null,
      webLink: msg.webLink ?? null,
      ...(direction ? { direction } : {}),
      autoReply,
      ...(msg.calendarMail ? { calendarMail: true } : {}),
      senderUserId,
    },
  }, (tx, activityId) =>
    moveLeadForSyncedEmail(tx, {
      contactId,
      activityId,
      at,
      senderUserId,
      direction,
      fromContact: senderContactId === contactId,
      autoReply,
      cause: p.mailCause,
      source: p.mailSource,
    }),
  (tx, activityId) =>
    fillGrowthEmail(tx, activityId, {
      subject: msg.subject,
      body,
      participants,
      payload: { [p.messageIdField]: msg.id, messageIdHeader: msg.messageIdHeader ?? null, webLink: msg.webLink ?? null },
    }),
  );
  return recorded;
}

/**
 * Fully drain one Gmail query, persisting every message that involves a mapped
 * contact. gmailSearchAll caps at one page-budget (~1000, newest first), so on a
 * query that exceeds it we walk BACKWARD in time (`before:` the oldest seen)
 * until a page isn't truncated — the whole query is drained before any caller
 * advances a watermark, never over unfetched mail. WALK_GUARD bounds a
 * pathological query; contact-scoped slices are small and never walk.
 */
async function drainGmailQuery<Q>(
  p: SyncProvider<Q>,
  userId: string,
  accessToken: string,
  accountEmail: string | null,
  query: Q,
  byEmail: Map<string, string>,
): Promise<number> {
  const WALK_GUARD = 12; // ≤ ~12k messages per query
  let added = 0;
  let scoped = query;
  const team = await teamSenders(db);
  for (let walk = 0; walk < WALK_GUARD; walk++) {
    const { items, truncated } = await p.searchAll(accessToken, accountEmail, scoped);
    let oldest = Infinity;
    for (const msg of items) {
      const t = new Date(msg.receivedAt).getTime();
      if (t < oldest) oldest = t;
      const sender = msg.from.email ? byEmail.get(msg.from.email.toLowerCase()) : undefined;
      for (const contactId of matchMessage(msg, byEmail)) {
        if (await persistEmail(p as SyncProvider<unknown>, userId, msg, contactId, accountEmail, sender, team)) added++;
      }
    }
    if (!truncated || !Number.isFinite(oldest)) break;
    scoped = p.olderThan(query, oldest);
  }
  return added;
}

/**
 * Sync one user's mail for a tick — contact-scoped either way (both paths only
 * fetch mail involving a known contact, so a query never drowns in unrelated
 * mailbox volume). Incremental drains one bounded slice and advances the
 * watermark to the slice boundary; the first run drains 90-day contact chunks
 * and advances only once EVERY chunk is drained — so an interrupted or
 * deadline-paused backfill never strands unfetched mail behind an advanced
 * watermark. `nextSyncAt: null` means "progressed but not done — don't advance".
 *
 * The backfill resumes at `backfill.cursor` rather than restarting at chunk 0,
 * which is what a rep whose book does not fit in one 90s tick used to do — the
 * same opening chunks every tick, forever, never reaching the tail. `cursor`
 * indexes a chunk list built from a stable (sorted) address order, so the same
 * index means the same chunk across ticks — barring a chunk whose every address
 * is unusable, which drops out of the list (see `chunkedQueries`) and costs at
 * most one re-drained or skipped chunk. When it completes, the watermark is
 * `backfill.startedAt`, not `now`: mail that landed while the backfill was
 * walking is then picked up by the incremental slices instead of skipped.
 */
async function syncEmails<Q>(
  p: SyncProvider<Q>,
  userId: string,
  byEmail: Map<string, string>,
  lastSyncAt: Date | null,
  backfill: { cursor: number; startedAt: Date },
  deadlineMs: number,
): Promise<{ added: number; nextSyncAt: Date | null; backfillCursor: number | null }> {
  const { accessToken, accountEmail } = await p.token(userId);
  const now = new Date();
  let added = 0;

  const incremental = lastSyncAt ? p.incrementalQueries([...byEmail.keys()], lastSyncAt, now) : null;
  const queries = incremental ? incremental.queries : p.backfillQueries([...byEmail.keys()]);
  const from = incremental ? 0 : Math.min(backfill.cursor, queries.length);
  for (let i = from; i < queries.length; i++) {
    if (Date.now() > deadlineMs) {
      // Out of budget. Incremental has nothing to remember (the slice is
      // re-derived from the watermark); the backfill remembers where it got to.
      return { added, nextSyncAt: null, backfillCursor: incremental ? null : i };
    }
    added += await drainGmailQuery(p, userId, accessToken, accountEmail, queries[i]!, byEmail);
  }
  if (incremental) return { added, nextSyncAt: incremental.until, backfillCursor: null };
  return { added, nextSyncAt: backfill.startedAt, backfillCursor: null };
}

/**
 * Whether something OTHER than the invite says this meeting happened: a
 * non-calendar `meeting` activity for the same contact within ~30 minutes of
 * its start — Arctic's recording, or a meeting a rep logged by hand.
 *
 * It is the probe the stub suppression makes, widened to also take a meeting
 * with no source, and narrowed by one: a booking made in Arctic suppresses the
 * stub and proves nothing. Suppression nulls the ledger row's `activityId`,
 * which carries the rebook marker, so for a booking the marker is the booking's
 * own entry (`bookingEntry`).
 *
 * A meeting that happened cannot want a rebook. A decline is then stale — they
 * said no and came anyway — and a cancellation is somebody tidying a past event
 * off their calendar.
 */
async function meetingRecorded(contactId: string, at: Date): Promise<boolean> {
  const [row] = await db
    .select({ id: activities.id })
    .from(activities)
    .where(
      and(
        eq(activities.contactId, contactId),
        eq(activities.kind, "meeting"),
        sql`COALESCE(${activities.payload}->>'source', '') NOT IN (${sql.raw(sqlList(PLANNED_MEETING_SOURCES))})`,
        sql`abs(extract(epoch from (${activities.occurredAt} - ${at.toISOString()}::timestamptz))) < 1800`,
      ),
    )
    .limit(1);
  return Boolean(row);
}

/** The entry of the Arctic booking this invite is, when it is one: what stands on the timeline in the stub's place. Cancelled ones too. */
async function bookingEntry(contactId: string, at: Date) {
  const startsAt = sql`(${activities.payload}->>'startsAt')::timestamptz`;
  const [row] = await db
    .select({ id: activities.id, title: sql<string | null>`${activities.payload}->>'title'`, followUpTaskId: activities.followUpTaskId })
    .from(activities)
    .where(
      and(
        eq(activities.contactId, contactId),
        sql`${activities.payload}->>'source' = ${ARCTIC_BOOKING_SOURCE}`,
        sql`abs(extract(epoch from (${startsAt} - ${at.toISOString()}::timestamptz))) < 1800`,
      ),
    )
    .orderBy(sql`abs(extract(epoch from (${startsAt} - ${at.toISOString()}::timestamptz)))`)
    .limit(1);
  return row ?? null;
}

/**
 * The contact's own name, for a sentence a rep reads. Null when they are gone.
 */
async function personName(contactId: string): Promise<string | null> {
  const [row] = await db
    .select({ firstName: contacts.firstName, lastName: contacts.lastName, email: contacts.email })
    .from(contacts)
    .where(eq(contacts.id, contactId))
    .limit(1);
  if (!row) return null;
  return `${row.firstName} ${row.lastName}`.trim() || row.email || "them";
}

/**
 * A decline or a cancellation: somebody has to act, and the lead stays exactly
 * where it is. Contained for the same reason the advance is — one bad row must
 * not cost the rest of the tick.
 */
async function raiseRebook(
  moves: { run: MeetingMoveRun },
  input: {
    contactId: string;
    at: Date;
    /** The meeting's own title; null when nothing records it any more. */
    meetingTitle: string | null;
    reason: RebookReason;
    once: { mark: string | null } | { deleting: true };
    tx?: DbOrTx;
  },
): Promise<void> {
  try {
    // A rebook is "rebook the discovery", so it asks the gate what a move
    // asks, the title included: a cancelled scoping call raises nothing.
    if (refuseMove(moves.run.gate, input.at, moves.run.moved, input.meetingTitle)) return;
    const person = await personName(input.contactId);
    if (!person) return;
    const write = (tx: DbOrTx) =>
      raiseRebookTask(tx, {
        contactId: input.contactId,
        person,
        meetingTitle: input.meetingTitle ?? "the meeting",
        at: input.at,
        reason: input.reason,
        once: input.once,
      });
    await (input.tx ? write(input.tx) : db.transaction(write));
  } catch (e) {
    console.error(
      `[calendar-status] rebook ${input.contactId}: ${e instanceof Error ? e.message : String(e)}`,
    );
  }
}

/** Record that the stage machine has had its one look at this booking. */
async function markStageSeen(tx: DbOrTx, eventId: string, contactId: string): Promise<void> {
  await tx
    .update(googleSyncedItems)
    .set({ stageSeenAt: new Date() })
    .where(
      and(
        eq(googleSyncedItems.itemKind, "event"),
        eq(googleSyncedItems.externalId, eventId),
        eq(googleSyncedItems.contactId, contactId),
      ),
    );
}

/**
 * Whether a booking this run did NOT claim is still owed its look — the case
 * every instance is in the first time somebody switches the flag on, because
 * the timeline claimed every meeting on every calendar months earlier.
 *
 * The cheap pure test comes first so the read only happens for the handful of
 * bookings that could still move something: with the gate shut, or for the
 * fortnight of past meetings the window carries, this costs nothing.
 */
async function stillOwedALook(
  gate: MeetingMoveRun["gate"],
  ev: CalendarEvent,
  contactId: string,
): Promise<boolean> {
  if (!mayReconsider(gate, new Date(ev.start), ev.subject)) return false;
  const [row] = await db
    .select({ stageSeenAt: googleSyncedItems.stageSeenAt })
    .from(googleSyncedItems)
    .where(
      and(
        eq(googleSyncedItems.itemKind, "event"),
        eq(googleSyncedItems.externalId, ev.id),
        eq(googleSyncedItems.contactId, contactId),
      ),
    )
    .limit(1);
  return row !== undefined && row.stageSeenAt === null;
}

/**
 * Play 19, third rung: a matched meeting says the discovery is booked.
 *
 * Contained on purpose — a lead in a state this cannot handle, or a database
 * error on one contact, must not cost the other contacts on this event, the
 * other events in this rep's window, or the other reps in this tick.
 *
 * ponytail: the claim and the move are two statements, not one transaction —
 * folding them together would mean a savepoint per contact so a failed move
 * could not poison the claim's transaction. It costs nothing now: a crash in
 * the gap leaves the booking unstamped, so the next tick offers it again.
 */
async function advanceOnBooking(
  moves: { run: MeetingMoveRun; repName: string | null },
  ev: CalendarEvent,
  contactId: string,
  userId: string,
): Promise<void> {
  try {
    const [person] = await db
      .select({ firstName: contacts.firstName, lastName: contacts.lastName, email: contacts.email })
      .from(contacts)
      .where(eq(contacts.id, contactId))
      .limit(1);
    if (!person) return;
    await db.transaction(async (tx) => {
      const result = await moveLeadForMeeting(tx, moves.run, {
        contactId,
        person: `${person.firstName} ${person.lastName}`.trim() || person.email || "them",
        at: new Date(ev.start),
        title: ev.subject,
        to: STAGE_KEY.meeting_booked,
        actorUserId: userId,
        source: CALENDAR_SOURCE,
        calendarOf: moves.repName,
        bookedAt: ev.created ? new Date(ev.created) : null,
        payload: { eventId: ev.id, start: ev.start },
      });
      // The stage machine has now looked at this booking, so it never looks
      // again: that is what makes a rep moving the lead back stick. A refusal
      // is not a look — the gate was shut, the meeting was historical or not a
      // discovery, or the run was full — and those keep their turn for a later
      // tick. In the same transaction as the move, so a crash cannot spend the
      // turn without moving the lead, or move it twice.
      if (!isRefusal(result)) await markStageSeen(tx, ev.id, contactId);
    });
  } catch (e) {
    console.error(
      `[calendar-status] ${contactId} / ${ev.id}: ${e instanceof Error ? e.message : String(e)}`,
    );
  }
}

/**
 * The Meetings box's row for a discovery invite (`bookFromCalendar`), asked on
 * every tick, so a meeting already in the calendar gets its row and a moved
 * invite moves it there. The same gate as the booked move, short of the cap,
 * which counts lead moves. Contained like the move.
 */
async function bookInBox(
  gate: MeetingMoveRun["gate"],
  ev: CalendarEvent,
  contactId: string,
  userId: string,
): Promise<void> {
  if (!mayReconsider(gate, new Date(ev.start), ev.subject)) return;
  try {
    await db.transaction((tx) =>
      bookFromCalendar(tx, {
        contactId,
        googleEventId: ev.id,
        scheduledAt: new Date(ev.start),
        createdAt: ev.created ? new Date(ev.created) : null,
        actorUserId: userId,
      }),
    );
  } catch (e) {
    console.error(`[meetings] ${contactId} / ${ev.id}: ${e instanceof Error ? e.message : String(e)}`);
  }
}

/**
 * Cancelled suggested in the Meetings box (`suggestCancelled`) for an invite
 * deleted, or declined by `contactId`; the people it has a meeting for, who get
 * no rebook task beside it. Contained like the move: a failure leaves nobody
 * in the box, so the rebook task stands in.
 */
async function cancelInBox(eventId: string, contactId?: string): Promise<Set<string>> {
  try {
    return await db.transaction((tx) => suggestCancelled(tx, { googleEventId: eventId, contactId }));
  } catch (e) {
    console.error(`[meetings] cancel ${eventId}: ${e instanceof Error ? e.message : String(e)}`);
    return new Set();
  }
}

/**
 * Synced events claimed from these calendars whose booking is inside the window and that the window no longer lists.
 * `prefix` keeps to one provider's keys.
 */
async function missingEvents(userIds: string[], listed: CalendarEvent[], limit: number, prefix?: string) {
  const now = Date.now();
  const seen = listed.map((ev) => ev.id);
  return db
    .selectDistinct({ externalId: googleSyncedItems.externalId, userId: googleSyncedItems.userId })
    .from(googleSyncedItems)
    .where(
      and(
        eq(googleSyncedItems.itemKind, "event"),
        inArray(googleSyncedItems.userId, userIds),
        ...(prefix ? [sql`starts_with(${googleSyncedItems.externalId}, ${prefix})`] : []),
        // The fingerprint is the booking's start as ISO, so it orders as text.
        sql`${googleSyncedItems.fingerprint} >= ${new Date(now - EVENT_DAYS_BACK * 86_400_000).toISOString()}`,
        sql`${googleSyncedItems.fingerprint} <= ${new Date(now + EVENT_DAYS_AHEAD * 86_400_000).toISOString()}`,
        ...(seen.length ? [notInArray(googleSyncedItems.externalId, seen)] : []),
      ),
    )
    .orderBy(googleSyncedItems.externalId)
    // ponytail: a bounded look per tick; the rest wait for the next one.
    .limit(limit);
}

/** What Google's `showDeleted` says of an event that is gone, for a source that has no such list. */
const cancelledEvent = (id: string): CalendarEvent => ({ id, status: "cancelled", subject: "", organizer: {}, attendees: [], start: "", end: "" });

/** The missing events of one mailbox that its provider says are gone, so they take the one cancellation path below. */
async function vanishedEvents<Q>(
  p: SyncProvider<Q>,
  userId: string,
  accessToken: string,
  listed: CalendarEvent[],
): Promise<CalendarEvent[]> {
  if (!p.eventsGone) return [];
  const missing = await missingEvents([userId], listed, 25, p.eventsGone.prefix);
  if (missing.length === 0) return [];
  const gone = await p.eventsGone.check(accessToken, missing.map((r) => r.externalId));
  return [...gone].map(cancelledEvent);
}

/** One mailbox's calendar as Fennec reads it itself. */
async function ownEvents<Q>(p: SyncProvider<Q>, userId: string): Promise<CalendarEvent[]> {
  const { accessToken } = await p.token(userId);
  const listed = await p.listEvents(accessToken, {
    people: [], // no pre-filter — matched locally against the whole contact book
    daysBack: EVENT_DAYS_BACK,
    daysAhead: EVENT_DAYS_AHEAD,
    limit: 250,
    showDeleted: true, // surface cancellations so we can remove their stubs
  });
  return [...listed, ...(await vanishedEvents(p, userId, accessToken, listed))];
}

/**
 * The calendars Arctic reads for us, filed as Fennec's own reading is. Each person's error, or null, for those it
 * spoke for; anybody else is read here, by the loop. Before the mail, which can take minutes: what was asked is filed
 * at once.
 */
async function syncEventsFromArctic<Q>(
  p: SyncProvider<Q>,
  connections: SyncConnection[],
  byEmail: Map<string, string>,
  run: MeetingMoveRun,
  summary: AutoSyncSummary,
): Promise<Map<string, string | null>> {
  const done = new Map<string, string | null>();
  const read = await calendarsFromArctic(p.id, connections, [...byEmail.keys()], { daysBack: EVENT_DAYS_BACK, daysAhead: EVENT_DAYS_AHEAD });
  if (read.size === 0) return done;
  const all = [...new Map([...read.values()].flat().map((ev) => [ev.id, ev])).values()];
  const gone = await goneInArctic(connections, await missingEvents([...read.keys()], all, MISSING_PER_TICK));
  for (const conn of connections) {
    const events = read.get(conn.userId);
    if (!events) continue;
    try {
      const cancelled = (gone.get(conn.userId) ?? []).map(cancelledEvent);
      summary.events += await recordEvents(conn.userId, p.eventSource, [...events, ...cancelled], byEmail, run.gate.enabled ? { run, repName: conn.userName } : null);
      done.set(conn.userId, null);
    } catch (e) {
      done.set(conn.userId, e instanceof Error ? e.message : "event sync failed");
    }
  }
  return done;
}

/** One person's meetings from Arctic, now: it said their calendar changed. Nothing for a person it does not speak for. */
export async function syncPersonFromArctic<Q = string>(userId: string, p: SyncProvider<Q> = googleSync as unknown as SyncProvider<Q>): Promise<AutoSyncSummary> {
  const summary: AutoSyncSummary = { users: 0, emails: 0, events: 0, errors: [] };
  if (!p.live() || arcticCalendarMode() !== "on") return summary;
  const connections = (await p.connections()).filter((c) => c.userId === userId);
  if (connections.length === 0) return summary;
  const done = await syncEventsFromArctic(p, connections, await syncableContacts(), await beginMeetingMoves(db), summary);
  summary.users = done.size;
  const error = done.get(userId);
  if (error) summary.errors.push({ userId, error });
  return summary;
}

/** `ARCTIC_CALENDARS=compare`: both readings of each calendar Arctic speaks for, and how many events differ, in the log. */
async function compareWithArctic<Q>(p: SyncProvider<Q>, connections: SyncConnection[], byEmail: Map<string, string>): Promise<void> {
  const read = await calendarsFromArctic(p.id, connections, [...byEmail.keys()], { daysBack: EVENT_DAYS_BACK, daysAhead: EVENT_DAYS_AHEAD });
  const total = { calendars: 0, same: 0, moved: 0, onlyFennec: 0, onlyArctic: 0, unread: 0 };
  for (const [userId, theirs] of read) {
    try {
      const own = (await ownEvents(p, userId)).filter((ev) => ev.status !== "cancelled" && matchEvent(ev, byEmail).length > 0);
      const one = compareCalendars(own, theirs);
      total.calendars++;
      for (const key of ["same", "moved", "onlyFennec", "onlyArctic"] as const) total[key] += one[key];
    } catch {
      total.unread++;
    }
  }
  console.log(`[arctic-calendars] ${p.eventSource} of ${connections.length}: ${Object.entries(total).map(([k, n]) => `${k}=${n}`).join(" ")}`);
}

async function recordEvents(
  userId: string,
  eventSource: string,
  events: CalendarEvent[],
  byEmail: Map<string, string>,
  /** Play 19's run: the gate, the cap counter, and the rep this calendar is. */
  moves: { run: MeetingMoveRun; repName: string | null } | null,
): Promise<number> {
  let added = 0;
  for (const ev of events) {
    if (ev.status === "cancelled") {
      // The Meetings box keeps the meeting and suggests Cancelled on it.
      const inBox = moves ? await cancelInBox(ev.id) : new Set<string>();
      // Cancelled/deleted — remove any timeline stub we wrote for this event.
      // Keyed on the event id (cancelled payloads carry no attendees to match),
      // so it clears the stub on every contact it had landed on.
      const rows = await db
        .select()
        .from(googleSyncedItems)
        .where(and(eq(googleSyncedItems.itemKind, "event"), eq(googleSyncedItems.externalId, ev.id)));
      for (const r of rows) {
        // The cancelled payload is sparse — usually an id and a status, with no
        // attendees and no start — so what the task needs is read off the row we
        // are about to delete: the ledger's fingerprint is the booking's start,
        // and the stub carries the title. Raising it inside the same transaction
        // as the delete is what makes it happen exactly once, however many reps
        // and ticks see the same cancellation.
        const [stub] = r.activityId
          ? await db
              .select({
                title: activities.title,
                occurredAt: activities.occurredAt,
                followUpTaskId: activities.followUpTaskId,
              })
              .from(activities)
              .where(eq(activities.id, r.activityId))
              .limit(1)
          : [];
        const at = stub?.occurredAt ?? (r.fingerprint ? new Date(r.fingerprint) : null);
        const booked = !stub && at && !Number.isNaN(at.getTime()) ? await bookingEntry(r.contactId, at) : null;
        // Three reasons not to chase this one, all decided before the row goes.
        // A meeting that was recorded HAPPENED — deleting a past event off a
        // calendar is tidying, not a cancellation. A meeting that already
        // raised a rebook must not raise a second one just because its marker
        // is about to be deleted along with the activity carrying it. And a
        // meeting in the Meetings box has its suggestion there, where the next
        // step a person chooses raises the task.
        const chase =
          Boolean(moves) &&
          !moves!.run.capped &&
          !inBox.has(r.contactId) &&
          Boolean(at) &&
          !Number.isNaN(at!.getTime()) &&
          !(stub ?? booked)?.followUpTaskId &&
          !(await meetingRecorded(r.contactId, at!));
        await db.transaction(async (tx) => {
          if (r.activityId) await tx.delete(activities).where(eq(activities.id, r.activityId));
          await tx.delete(googleSyncedItems).where(eq(googleSyncedItems.id, r.id));
          if (chase) {
            await raiseRebook(moves!, {
              contactId: r.contactId,
              at: at!,
              meetingTitle: booked?.title ?? stripMeetingPrefix(stub?.title),
              reason: "cancelled",
              // The stub is going with this transaction, so there is nothing
              // left to mark: the delete is the once-only guard.
              once: { deleting: true },
              tx,
            });
          }
        });
      }
      continue;
    }
    const contactIds = matchEvent(ev, byEmail);
    if (contactIds.length === 0) continue;
    const responses = moves ? eventResponses(ev, byEmail) : EMPTY_RESPONSES;
    for (const contactId of contactIds) {
      // If Arctic already recorded this meeting (rich transcript activity), it
      // owns the timeline entry — don't add or keep a bare calendar stub beside
      // it. Detect a non-stub `meeting` for this contact within ~30m of the event
      // start (scheduled-vs-actual drift). ponytail: time-window heuristic — no
      // shared id between Calendar and Arctic — so two DISTINCT same-contact
      // meetings <30m apart could false-positive (rare); we only ever touch the
      // stub keyed to THIS event, never a neighbour's.
      const [recallDup] = await db
        .select({ id: activities.id })
        .from(activities)
        .where(
          and(
            eq(activities.contactId, contactId),
            eq(activities.kind, "meeting"),
            sql`${activities.payload}->>'source' NOT IN (${sql.raw(CALENDAR_STUBS)})`,
            sql`abs(extract(epoch from (${activities.occurredAt} - ${new Date(ev.start).toISOString()}::timestamptz))) < 1800`,
          ),
        )
        .limit(1);
      // Whether THIS run is the one that first saw this (event, contact) — see
      // claimAndRecord. It licenses a stage move, and so does a booking claimed
      // back when the flag was off and never offered to the stage machine since
      // (`stillOwedALook`). The two together are "this booking has never been
      // looked at", which is what "a rep's move back wins" actually needs.
      let claimed: boolean;
      if (recallDup) {
        // Claim the ledger (so we stop re-checking) and drop any stub WE wrote for
        // this exact event (calendar-first ordering); Arctic-first just skips.
        // The claim still happens, and is still reported: a meeting Arctic
        // recorded had a calendar invite too, and that invite is what moved the
        // lead to booked on the way past. Suppressing the stub must not suppress
        // the status — advance first, then decide whose stub survives.
        const inserted = await db
          .insert(googleSyncedItems)
          .values({
            id: newId("gsi"),
            userId,
            itemKind: "event",
            externalId: ev.id,
            contactId,
            fingerprint: ev.start,
          })
          .onConflictDoNothing({
            target: [
              googleSyncedItems.itemKind,
              googleSyncedItems.externalId,
              googleSyncedItems.contactId,
            ],
          })
          .returning({ id: googleSyncedItems.id });
        claimed = inserted.length > 0;
        const [row] = await db
          .select()
          .from(googleSyncedItems)
          .where(
            and(
              eq(googleSyncedItems.itemKind, "event"),
              eq(googleSyncedItems.externalId, ev.id),
              eq(googleSyncedItems.contactId, contactId),
            ),
          )
          .limit(1);
        if (row?.activityId) {
          await db.transaction(async (tx) => {
            await tx.delete(activities).where(eq(activities.id, row.activityId!));
            await tx
              .update(googleSyncedItems)
              .set({ activityId: null })
              .where(eq(googleSyncedItems.id, row.id));
          });
        }
      } else {
        const claim = await claimAndRecord(userId, "event", ev.id, contactId, ev.start, {
          kind: "meeting",
          subjectType: "contact",
          subjectId: contactId,
          contactId,
          actorUserId: userId,
          title: `Meeting — ${ev.subject}`,
          body: [ev.location, ev.meetingUrl].filter(Boolean).join("\n") || null,
          participants: ev.attendees.map((a) => a.email ?? "").filter(Boolean),
          occurredAt: new Date(ev.start),
          payload: {
            source: eventSource,
            eventId: ev.id,
            start: ev.start,
            end: ev.end,
            meetingUrl: ev.meetingUrl ?? null,
            webLink: ev.webLink ?? null,
          },
        });
        claimed = claim.claimed;
        if (claim.recorded) {
          added++;
        } else {
          // Already synced — reschedule? Move the existing activity instead of duplicating.
          const [existing] = await db
            .select()
            .from(googleSyncedItems)
            .where(
              and(
                eq(googleSyncedItems.itemKind, "event"),
                eq(googleSyncedItems.externalId, ev.id),
                eq(googleSyncedItems.contactId, contactId),
              ),
            )
            .limit(1);
          if (existing && existing.fingerprint !== ev.start && existing.activityId) {
            await db.transaction(async (tx) => {
              await tx
                .update(activities)
                .set({ occurredAt: new Date(ev.start), title: `Meeting — ${ev.subject}` })
                .where(eq(activities.id, existing.activityId!));
              await tx
                .update(googleSyncedItems)
                .set({ fingerprint: ev.start })
                .where(eq(googleSyncedItems.id, existing.id));
            });
          } else if (existing?.activityId && moves?.run.gate.discoveryTitle.trim()) {
            // A decline and the move read the invite as it is now, but the
            // cancellation rebook for an invite with no meeting in the Meetings
            // box only has this entry, whose title otherwise changes only with
            // the time. A booking renamed after its one look (every booking the
            // flag saw before a phrase was set) would then be chased when
            // declined and not when cancelled, so while a phrase is set the
            // entry follows the invite on every tick. Blank, the title decides
            // nothing and stays as synced.
            const title = `Meeting — ${ev.subject}`;
            await db
              .update(activities)
              .set({ title })
              .where(and(eq(activities.id, existing.activityId), ne(activities.title, title)));
          }
        }
      }
      // The Meetings box: a decline suggests Cancelled on the invite's meeting
      // there instead of raising a rebook task.
      const declined = Boolean(moves) && responses.get(contactId) === "declined";
      const inBox = declined && (await cancelInBox(ev.id, contactId)).size > 0;
      if (moves && !moves.run.capped) {
        if (declined) {
          // A decline is a fact about an invite, not about the lead. It raises a
          // task and leaves the status exactly where it is — including where a
          // booking already moved it, because the meeting may still be rebooked.
          // A meeting in the Meetings box has Cancelled suggested there instead.
          //
          // Unless the meeting happened anyway, in which case there is nothing
          // to rebook AND nothing to mark: the recording is what suppressed the
          // stub and nulled the ledger's `activityId`. Raising without a marker
          // is a task every ten minutes for as long as the event stays in the
          // window, which is the one outcome this whole file is written to avoid.
          const [row] = await db
            .select({ activityId: googleSyncedItems.activityId })
            .from(googleSyncedItems)
            .where(
              and(
                eq(googleSyncedItems.itemKind, "event"),
                eq(googleSyncedItems.externalId, ev.id),
                eq(googleSyncedItems.contactId, contactId),
              ),
            )
            .limit(1);
          if (!inBox && !(await meetingRecorded(contactId, new Date(ev.start)))) {
            await raiseRebook(moves, {
              contactId,
              at: new Date(ev.start),
              meetingTitle: ev.subject,
              reason: "declined",
              once: { mark: row?.activityId ?? (await bookingEntry(contactId, new Date(ev.start)))?.id ?? null },
            });
          }
        } else if (claimed || (await stillOwedALook(moves.run.gate, ev, contactId))) {
          await advanceOnBooking(moves, ev, contactId, userId);
        }
      }
      // After the booked move has had its turn, so the meeting is booked where
      // the calendar was allowed to set the stage, and a capped run books it
      // on the next tick with the move.
      if (moves && !declined) await bookInBox(moves.run.gate, ev, contactId, userId);
    }
  }
  return added;
}

export interface AutoSyncSummary {
  users: number;
  emails: number;
  events: number;
  errors: Array<{ userId: string; error: string }>;
}

/**
 * One tick: sync every connected account of one provider. Per-user failures
 * are recorded on the connection (auto_sync_note) and never sink the other
 * users. Real provider only (`live`): mock mode serves the panel, not
 * background writes.
 */
export async function runAutoSync<Q = string>(
  p: SyncProvider<Q> = googleSync as unknown as SyncProvider<Q>,
): Promise<AutoSyncSummary> {
  const summary: AutoSyncSummary = { users: 0, emails: 0, events: 0, errors: [] };
  if (!p.live()) return summary;

  const connections = await p.connections();
  if (connections.length === 0) return summary;
  const byEmail = await syncableContacts();
  // One run for the whole tick, so the cap counts leads across every rep rather
  // than handing each connected calendar its own budget.
  const run = await beginMeetingMoves(db);

  const mode = arcticCalendarMode();
  if (mode === "on") await copyToArctic(p.id, connections, { clientId: p.clientId(), keyOf: (userId) => p.key(userId) });
  const fromArctic = mode === "on" ? await syncEventsFromArctic(p, connections, byEmail, run, summary) : new Map<string, string | null>();
  if (mode === "compare") await compareWithArctic(p, connections, byEmail);

  const deadlineMs = Date.now() + TICK_BUDGET_MS;
  for (const conn of connections) {
    if (Date.now() > deadlineMs) break; // out of budget — remaining reps run next tick
    summary.users++;
    let note: string | null = null;
    // Mail leg checkpoints its own watermark the moment it succeeds, so a later
    // calendar failure can't discard a finished (expensive) backfill.
    try {
      // A backfill that has not started yet stamps its start instant now, so
      // completion many ticks later still advances the watermark to when the
      // 90-day window was actually taken.
      const backfill = {
        cursor: conn.backfillCursor ?? 0,
        startedAt: conn.backfillStartedAt ?? new Date(),
      };
      const mail = await syncEmails(p, conn.userId, byEmail, conn.autoSyncAt, backfill, deadlineMs);
      summary.emails += mail.added;
      if (mail.nextSyncAt) {
        await p.saveProgress(conn.userId, {
          autoSyncAt: mail.nextSyncAt,
          backfillCursor: null,
          backfillStartedAt: null,
        });
      } else if (mail.backfillCursor !== null) {
        await p.saveProgress(conn.userId, {
          backfillCursor: mail.backfillCursor,
          backfillStartedAt: backfill.startedAt,
        });
      }
    } catch (e) {
      note = e instanceof Error ? e.message : "mail sync failed";
    }
    // Calendar leg has no watermark (fixed rescan window), so its failure only
    // records a note — it never resets mail progress.
    try {
      const filed = fromArctic.get(conn.userId);
      if (filed) throw new Error(filed);
      if (filed === undefined) {
        const events = await ownEvents(p, conn.userId);
        summary.events += await recordEvents(conn.userId, p.eventSource, events, byEmail, run.gate.enabled ? { run, repName: conn.userName } : null);
      }
    } catch (e) {
      const m = e instanceof Error ? e.message : "event sync failed";
      note = note ? `${note} | ${m}` : m;
    }
    if (note) summary.errors.push({ userId: conn.userId, error: note });
    await p.saveProgress(conn.userId, { autoSyncNote: note ? note.slice(0, 500) : null });
  }
  return summary;
}

/**
 * One-contact email backfill (job `google.backfill_contact`, enqueued when a
 * contact is born with / gains an email). The general sync backfills a rep's
 * whole book only on that rep's FIRST tick, so a contact added later would never
 * get their prior correspondence — this pulls the last 90 days of mail involving
 * their address from every connected rep onto their timeline. Dedups against the
 * shared google_synced_items ledger, so it never double-writes what the general
 * sync already has.
 */
export async function backfillContactHistory<Q = string>(
  contactId: string,
  p: SyncProvider<Q> = googleSync as unknown as SyncProvider<Q>,
): Promise<{ emails: number }> {
  // Sign-in only for the reason `runAutoSync` gives; a job queued before the
  // switch lands here too.
  if (!p.live()) return { emails: 0 };
  const [row] = await db
    .select({ email: contacts.email })
    .from(contacts)
    .where(eq(contacts.id, contactId))
    .limit(1);
  const email = row ? normalizeEmail(row.email) : null;
  if (!email) return { emails: 0 };
  // Colleagues (our own Workspace domains) are contacts but not correspondence.
  if (new Set(allowedEmailDomains()).has(email.split("@")[1] ?? "")) return { emails: 0 };

  const [query] = p.backfillQueries([email]); // one contact's 90-day chunk
  if (query === undefined) return { emails: 0 };
  const byEmail = new Map([[email, contactId]]);
  const connections = await p.connections();

  let emails = 0;
  for (const conn of connections) {
    try {
      const { accessToken, accountEmail } = await p.token(conn.userId);
      emails += await drainGmailQuery(p, conn.userId, accessToken, accountEmail, query, byEmail);
    } catch {
      // Per-rep failure — skip; the general sync still covers this contact forward.
    }
  }
  return { emails };
}
