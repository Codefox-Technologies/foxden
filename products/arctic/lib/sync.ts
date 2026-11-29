import "server-only";
import { BotCapacityError, createBot, detectPlatform } from "./bot";
import { PlaygroundBotLimitError } from "./playground-limits";
import { reconcileLostBots } from "./bot-reaper";
import {
  claimUpcomingDispatch,
  getPeopleImagesRefreshedAt,
  getUsersByEmails,
  isUniqueViolation,
  listCalendarMeetingsForOwner,
  listDeletedCalendarEvents,
  listDueUpcomingMeetings,
  listSyncConnections,
  markStuckMeetingsFailed,
  orgCalendarMeetingExists,
  reapStaleDispatchClaims,
  releaseDispatchClaim,
  setCalendarLastSyncedAt,
  upcomingOrgCalendarMeeting,
  upsertMeeting,
  type CalendarConnection,
} from "./db";
import { type CalendarEventAttendee, type UpcomingEvent } from "./calendar";
import { getValidAccessToken, listUpcomingMeetEventsFor } from "./calendar-provider";
import { ensureOrgCalendarConnections } from "./calendar-org";
import {
  DISPATCH_GRACE_MS,
  DISPATCH_LEAD_MS,
  decideAutoJoin,
  dispatchTiming,
  isInternalCall,
  joinableLate,
  shouldDispatch,
} from "./auto-join";
import { decideAutoShare } from "./auto-share";
import { autoShareLevel, chosenSharing } from "./org-settings";
import { deletedInOrg, planEventSync } from "./sync-plan";
import { hasPhotoScope, refreshPeopleImagesForOrg } from "./people-images";
import { publish } from "./live";
import { notifyBotStatus } from "./notifications";
import { domainOf } from "./tenancy";
import { resolveDetected, withImplicitOrganizer } from "./participant-match";
import type { Visibility } from "@codefox/shared/access";
import type { InvitedAttendee, Meeting } from "./types";

/**
 * Calendar sync engine — two deliberately separate halves, because importing a
 * meeting and sending a bot to it are different decisions made at different
 * times:
 *
 *  IMPORT (per connection, every tick). Mirror the owner's Meet-link events —
 *  the next 7 days AND the last 90 — into `Meeting` rows: new events land as
 *  `status: "upcoming"` with no bot, or `"not_recorded"` when the call already
 *  finished (history the bot was never in; there is no bot decision left to
 *  make). Reschedules/renames/RSVP changes update the same row in place,
 *  cancellations flip it to `cancelled`. WHAT to change is
 *  decided by the pure diff planner (`lib/sync-plan.ts`); this file only
 *  applies its plan. Import is unconditional — even a rule-"none" connection
 *  gets rows, because the row is the thing a per-meeting override opts in.
 *
 *  DISPATCH (due-sweep, after import). A bot goes out only when
 *  `shouldDispatch` (`lib/auto-join.ts`) says so: the row is still `upcoming`,
 *  its start is inside the lead/grace window, and the owner's rule (or their
 *  per-meeting override) wants it recorded. That predicate is the same one the
 *  UI badges evaluate, so the sweep and the badge can never disagree. Rows
 *  whose grace window closed before a bot ever went stop churning: `failed`
 *  ("missed join window") when the rule wanted the bot there, `not_recorded`
 *  when it never did.
 *
 * The split is load-bearing: a meeting three days out must exist in Arctic
 * today (Sidebar "Upcoming", join badges, the record/don't-record toggle) and
 * must NOT get a bot until T-2 min. Idempotent under cron/sync-now races —
 * the per-user (created_by, calendar_event_id) index and the org-wide
 * join_slot index absorb duplicate writers, and dispatch flips status so a
 * second sweep sees nothing to do.
 */

function newId(prefix: string): string {
  return `${prefix}_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`;
}

// Skip a tick if the previous run is still going (cron fires every minute).
let running = false;

interface SyncResult {
  connections: number;
  created: number;
  updated: number;
  cancelled: number;
  dispatched: number;
  /** Stuck meetings flipped to `failed` by the reconciliation sweep this tick. */
  reconciled: number;
  /** People-image cache refreshes attempted this tick (stale-org sweep). */
  photosRefreshed: number;
  errors: string[];
  skipped?: boolean;
}

/** People-image cache staleness threshold. Google directory changes are slow. */
const PHOTO_STALE_MS = 7 * 24 * 60 * 60 * 1_000;

/**
 * Import-ahead window. Passed to `listUpcomingMeetEventsFor` explicitly (rather
 * than relying on its identical default) so the DB diff window below can never
 * drift from the fetch window — the disappearance-cancel in the planner is
 * only sound for rows INSIDE the window the fetch actually covered.
 */
const LOOKAHEAD_DAYS = 7;
const LOOKAHEAD_MS = LOOKAHEAD_DAYS * 24 * 60 * 60_000;

/**
 * Import-behind window. Calls that already finished land as `not_recorded`
 * history rows, so the list's Yesterday / This week / This month / Earlier
 * groups hold what actually happened rather than only the calls a bot was sent
 * to. 90 days fills every one of those groups on a first sync; the fetch
 * paginates, so widening it further costs requests, not silently-dropped days.
 *
 * ponytail: the history half is re-fetched every tick even though past events
 * barely change — one extra Google list call per connection per minute, which
 * is nothing at our scale. If it ever shows up on the API bill, the upgrade is
 * a `history_synced_through` column on calendar_connections and a much shorter
 * window on ticks after the first.
 */
const LOOKBEHIND_DAYS = 90;
const LOOKBEHIND_MS = LOOKBEHIND_DAYS * 24 * 60 * 60_000;

/**
 * Map calendar attendees onto our persisted shape, cross-referenced against a
 * `users` lookup so meetings imported by the sync carry the same hydrated
 * `userId` / `image` / display-name-fallback the manual dispatch path gets.
 * `userByEmail` is `email.toLowerCase()` → users row (pre-fetched by the
 * caller in one batched query). Never overwrite an existing displayName that
 * came from calendar — only fill it when calendar's displayName was missing.
 */
function toInvitedAttendees(
  attendees: CalendarEventAttendee[] | undefined,
  userByEmail: Map<string, { id: string; name: string | null; image: string | null }>
): InvitedAttendee[] {
  return (attendees ?? []).map((a) => {
    const u = userByEmail.get(a.email.toLowerCase());
    return {
      email: a.email,
      displayName: a.displayName ?? u?.name ?? undefined,
      responseStatus: a.responseStatus,
      isOrgMember: a.isOrgMember,
      userId: u?.id,
      image: u?.image ?? undefined,
    };
  });
}

/** `end − start` in whole seconds, or 0 when Google gave no usable end. */
function durationSecOf(ev: UpcomingEvent): number {
  if (!ev.end) return 0;
  const ms = Date.parse(ev.end) - Date.parse(ev.start);
  return Number.isFinite(ms) && ms > 0 ? Math.round(ms / 1000) : 0;
}

/** The connection owner's own RSVP, read off the event's attendee list. */
function selfResponseStatusOf(ev: UpcomingEvent): InvitedAttendee["responseStatus"] | undefined {
  return ev.attendees?.find((a) => a.self)?.responseStatus;
}

/**
 * Materialize a brand-new `upcoming` meeting row from a confirmed event.
 *
 * Access is decided here and only here, by the shared matrix
 * (`lib/auto-share.ts`) reading the owner's connection rule. A never-answered
 * rule arrives as `null` and lands on `orgDefault` — the level the org's admin
 * chose — or `"private"` when the org never chose, so an install that never
 * opts in sees no change at all. Import-time only: nothing
 * re-derives an existing row's visibility later (see `refreshMeeting`).
 *
 * `sharedLevel` is the ORG's default — how widely a meeting the matrix decides
 * to share actually goes. Passed in rather than read here so the settings row
 * is fetched once per sync tick instead of once per imported event, and so this
 * function still takes everything it needs as arguments.
 */
function materializeMeeting(
  ev: UpcomingEvent,
  conn: CalendarConnection,
  userByEmail: Map<string, { id: string; name: string | null; image: string | null }>,
  nowMs: number,
  sharedLevel: Visibility,
  orgDefault: Visibility | null
): Meeting {
  const attendees = ev.attendees ?? [];
  // Could we point at the connection owner in this event at all? Their own
  // attendee row matching, or being the organizer, both count. An event with no
  // attendee list is vacuously fine — there is no peer to miscount.
  const ownerIdentified =
    attendees.length === 0 || attendees.some((a) => a.self) || ev.organizer?.self === true;
  return {
    id: newId("m"),
    orgId: conn.orgId,
    createdBy: conn.userId,
    visibility: decideAutoShare({
      rule: conn.autoShareRule ?? null,
      sharedLevel,
      orgDefault,
      // The owner's own attendee row is not a peer — a solo event with only
      // `self` on it must never read as "someone else from the org is here".
      //
      // `ownerIdentified` guards the case where we cannot point at the owner at
      // all. Google flags `self` on the row itself and can never reach it. Graph
      // does not flag anything, so `mapAttendees` infers self by matching the
      // stored account address; a same-domain ALIAS on the owner's own row
      // (`j.smith@acme.com` against a stored `john@acme.com`) matches nothing,
      // and `/me` cannot help — it returns the primary SMTP and one UPN, never
      // the proxyAddresses that produce aliases. The owner then counts as his
      // own org peer and `decideAutoShare` shares a solo meeting at the org's
      // level, permanently, because visibility is decided once at import and
      // never re-derived.
      //
      // So when the owner is nowhere to be found, the peer count is not evidence
      // and must not drive sharing. Reporting 0 fails toward private. That can
      // under-share a genuine group meeting, which the user can still share by
      // hand; over-sharing has no correction path at all.
      orgPeers: ownerIdentified
        ? attendees.filter((a) => a.isOrgMember && !a.self).length
        : 0,
      externals: attendees.filter((a) => !a.isOrgMember).length,
      organizerSelf: ev.organizer?.self,
      organizerPrivate: ev.organizerPrivate,
    }),
    // Ingest-only signals, snapshot on the JSON doc because they cannot be
    // recovered from a later sync: the organizer's own private flag (keeps the
    // row private and suppresses the share nudge) and where this visibility
    // came from.
    organizerPrivate: ev.organizerPrivate,
    visibilitySource: "auto",
    source: "calendar",
    calendarEventId: `${ev.id}:${ev.start}`,
    title: ev.title,
    platform: detectPlatform(ev.meetingUrl),
    meetingUrl: ev.meetingUrl,
    botId: null,
    startedAt: ev.start,
    durationSec: durationSecOf(ev),
    // An event discovered after its join window closed is history, not
    // schedule: it lands terminal, which is also what keeps a bot out of it —
    // every dispatch path gates on `upcoming`. `dispatchTiming` (not a bare
    // `start < now`) so a call that began moments ago is still imported as
    // schedule and the grace-window catch-up keeps working.
    // A call still running with time left (joinableLate) is schedule too, so
    // this tick's dispatch pass can still send a bot to it — but only on a
    // connection that has synced before. On the first sync every running call
    // is a discovery, not a change, and a bot walking into the meeting someone
    // was in when they connected their calendar is a surprise, not a catch-up.
    status:
      dispatchTiming(ev.start, nowMs) === "missed" &&
      !(conn.lastSyncedAt && joinableLate(ev.start, durationSecOf(ev), nowMs))
        ? "not_recorded"
        : "upcoming",
    organizerEmail: ev.organizer?.email,
    organizerSelf: ev.organizer?.self,
    selfResponseStatus: selfResponseStatusOf(ev),
    participants: [],
    invitedAttendees: withImplicitOrganizer(
      toInvitedAttendees(ev.attendees, userByEmail),
      ev.organizer,
      userByEmail,
    ),
    rawNotes: "",
    enhancedNotes: null,
    summary: null,
    transcript: [],
  };
}

/**
 * Refresh an existing row from its event (reschedule / rename / RSVP change /
 * restore-from-cancelled). Same row id — `upsertMeeting` recomputes the
 * join_slot from the new start, and because the id is unchanged the old slot
 * frees itself. The spread keeps everything the calendar doesn't own — most
 * importantly `autoJoinOverride`: a reschedule must never wipe the owner's
 * record/don't-record choice.
 */
function refreshMeeting(
  row: Meeting,
  ev: UpcomingEvent,
  userByEmail: Map<string, { id: string; name: string | null; image: string | null }>
): Meeting {
  const invited = withImplicitOrganizer(
    toInvitedAttendees(ev.attendees, userByEmail),
    ev.organizer,
    userByEmail,
  );
  return {
    ...row,
    calendarEventId: `${ev.id}:${ev.start}`,
    title: ev.title,
    platform: detectPlatform(ev.meetingUrl),
    meetingUrl: ev.meetingUrl,
    startedAt: ev.start,
    durationSec: durationSecOf(ev),
    status: "upcoming",
    organizerEmail: ev.organizer?.email,
    organizerSelf: ev.organizer?.self,
    selfResponseStatus: selfResponseStatusOf(ev),
    invitedAttendees: invited,
    // Heal stale roster-match verdicts against the refreshed invitee list —
    // a quiet meeting never re-runs the match after its single join-time scrape.
    ...(row.detectedParticipants
      ? { detectedParticipants: resolveDetected(row.detectedParticipants, invited) }
      : {}),
  };
}

/**
 * A teammate's row for a call this connection's owner organizes, made the
 * organizer's: refreshed from the organizer's own event (its id, their RSVP,
 * `organizerSelf`), owned by them, and without the previous owner's
 * record/don't-record override, which was never theirs to decide. Shares stay
 * as they are. Visibility the matrix chose (`visibilitySource` "auto") is
 * decided again on the organizer's own rule, since the invitee's rule (often
 * unanswered, so private) was never theirs to set; one a person chose by hand
 * stays as chosen.
 */
function handOverToOrganizer(
  row: Meeting,
  ev: UpcomingEvent,
  conn: CalendarConnection,
  userByEmail: Map<string, { id: string; name: string | null; image: string | null }>,
  sharedLevel: Visibility,
  orgDefault: Visibility | null
): Meeting {
  const { autoJoinOverride: _previousOwners, ...next } = refreshMeeting(row, ev, userByEmail);
  const handed: Meeting = { ...next, createdBy: conn.userId };
  if (row.visibilitySource !== "auto") return handed;
  const attendees = ev.attendees ?? [];
  const peers = attendees.filter((a) => a.isOrgMember && !a.self).length;
  return {
    ...handed,
    visibility: decideAutoShare({
      rule: conn.autoShareRule ?? null,
      sharedLevel,
      orgDefault,
      orgPeers: peers,
      externals: attendees.filter((a) => !a.isOrgMember).length,
      organizerSelf: ev.organizer?.self,
      organizerPrivate: ev.organizerPrivate,
    }),
    organizerPrivate: ev.organizerPrivate,
  };
}

export interface SingleConnectionSyncResult {
  /** New calendar meetings imported this run (`upcoming`, or `not_recorded`
   *  for calls that already finished). */
  created: number;
  /** Existing rows refreshed (reschedule / rename / RSVP change / restore). */
  updated: number;
  /** Rows flipped to `cancelled` (event cancelled or vanished from the feed). */
  cancelled: number;
  /** Meetings whose bot dispatch actually landed this run. */
  dispatched: number;
  /**
   * Ids of the meetings behind `dispatched` — lets `runCalendarSync`'s global
   * due-sweep skip rows this connection's own pass already handled this tick.
   */
  dispatchedIds: string[];
  /** Per-step failure messages (never contains attendee emails or event titles). */
  errors: string[];
}

/**
 * Dispatch a due `upcoming` meeting. Returns true on success. Deliberately
 * dumb: callers guarantee the gate (`shouldDispatch`) — this only sends the
 * bot and records the flip to `scheduled`. On failure (most likely the box is
 * at its concurrency cap) the row STAYS `upcoming`, so the next tick retries
 * it for as long as the grace window holds.
 */
async function tryDispatch(m: Meeting, errors: string[]): Promise<boolean> {
  // Atomic claim BEFORE createBot: both dispatch call sites (the per-connection
  // pass in syncOneConnection and runCalendarSync's global due-sweep) can race
  // a concurrent sync-now request for the same due row — the `running` flag
  // only serializes cron-vs-cron. The conditional-update claim makes exactly
  // one racer proceed; losers return false silently (the winner's dispatch
  // covers the meeting). This also makes the dispatchedIds guard in
  // runCalendarSync belt-and-braces rather than load-bearing.
  if (!(await claimUpcomingDispatch(m.id))) return false;
  try {
    const bot = await createBot(m.meetingUrl, {
      meetingId: m.id,
      meetingTitle: m.title,
      // Whatever the row already says (decided at materialize by the owner's
      // share rule, or chosen by hand since) — passed through so the bot's
      // `@arctic link` reply can flag it. Not an ACL enforcement point; the
      // `?? "private"` is the cautious read of an unset field, not a default.
      visibility: m.visibility ?? "private",
      // Whose notetaker joins: the meeting's own org, so a scheduled dispatch
      // carries the same tenant identity a manual one would.
      orgId: m.orgId,
    });
    // botOrigin too, as the manual dispatch does: with a multi-instance fleet,
    // everything that later talks to this bot (present, stop) routes by it.
    await upsertMeeting({
      ...m,
      botId: bot.id,
      botOrigin: bot.origin ?? null,
      botDispatchedAt: new Date().toISOString(),
      status: "scheduled",
      dispatchError: undefined,
    });
    return true;
  } catch (err) {
    errors.push(`dispatch ${m.id}: ${err instanceof Error ? err.message : String(err)}`);
    // Release the claim so the row stays `upcoming` + botless and the next
    // tick retries it for as long as the grace window holds.
    try {
      await releaseDispatchClaim(
        m.id,
        err instanceof BotCapacityError ? "capacity" : err instanceof PlaygroundBotLimitError ? "playground_limit" : undefined,
      );
    } catch (releaseErr) {
      errors.push(
        `release ${m.id}: ${releaseErr instanceof Error ? releaseErr.message : String(releaseErr)}`,
      );
    }
    return false;
  }
}

/**
 * Sync one connection: fetch the 7-day window, diff it against the owner's
 * existing calendar rows (`planEventSync`), apply the plan, stamp
 * `last_synced_at`, then run a dispatch pass over this owner's rows so the
 * on-demand `/api/calendar/sync-now` button still sends a bot right before a
 * meeting without waiting for the next cron tick. Shared by that route and the
 * cron sweep. Reconciliation, the global due-sweep, and the people-image
 * refresh are cron-scoped concerns and intentionally NOT here.
 */
export async function syncOneConnection(
  conn: CalendarConnection,
): Promise<SingleConnectionSyncResult> {
  const errors: string[] = [];
  const dispatchedIds: string[] = [];
  let created = 0;
  let updated = 0;
  let cancelled = 0;
  let dispatched = 0;

  const accessToken = await getValidAccessToken(conn);

  // Diff window for existing rows, taken immediately BEFORE the fetches so it
  // matches the window Google actually answers for ([fetchNow-90d, fetchNow+7d]
  // with fetchNow >= nowMs). The planner's disappearance-cancel ("row in
  // window, absent from response") is only sound for rows the fetch could have
  // returned — a row outside the fetched window must never be cancelled for
  // not showing up in it. Google's timeMin cuts on event END time, so every
  // row starting at/after `nowMs - 90d` still has its event in the response if
  // it exists at all. Only `upcoming` rows are cancellable anyway, and nothing
  // stays `upcoming` for long once its grace window closes — so the widened
  // low edge adds no new cancel risk to the history it now covers.
  const nowMs = Date.now();
  const windowFrom = new Date(nowMs - LOOKBEHIND_MS).toISOString();
  const windowTo = new Date(nowMs + LOOKAHEAD_MS).toISOString();

  // TWO fetches, not one widened window. Google caps a page at 250 events
  // ordered by start time, so a single [now-90d, now+7d] request on a busy
  // calendar truncates on the FUTURE side — silently starving dispatch of the
  // meetings that still need a bot. Separate calls give the schedule and the
  // history their own budget, and a history page that truncates costs only
  // older rows. The windows overlap on a call running right now (timeMin cuts
  // on event END, timeMax on event START), so merge de-duped by event id.
  const [ahead, behind] = await Promise.all([
    listUpcomingMeetEventsFor(conn, accessToken, {
      lookaheadDays: LOOKAHEAD_DAYS,
    }),
    listUpcomingMeetEventsFor(conn, accessToken, {
      lookbehindDays: LOOKBEHIND_DAYS,
      lookaheadDays: 0,
    }),
  ]);
  const events = [
    ...new Map([...ahead.events, ...behind.events].map((e) => [e.id, e])).values(),
  ];
  // Either page truncating suppresses the planner's disappearance-cancel: a
  // short page can't prove an event is gone, whichever half dropped it.
  const truncated = ahead.truncated || behind.truncated;
  // `tombs`: calendar meetings deleted in this org, which the look-behind would
  // otherwise import again on this tick. The owner's own go to the planner
  // (rule 7); everyone's to the org-wide check in the creates loop.
  const [existing, tombs] = await Promise.all([
    listCalendarMeetingsForOwner(conn.userId, windowFrom, windowTo),
    listDeletedCalendarEvents(conn.orgId),
  ]);
  const deleted = new Map(
    tombs.filter((t) => t.ownerUserId === conn.userId).map((t) => [t.eventId, t]),
  );
  const fullById = new Map(existing.map((m) => [m.id, m]));

  const plan = planEventSync(
    events,
    // Rows off the calendar always carry calendarEventId; the filter is a
    // type-level narrowing (Meeting has it optional), not a runtime branch.
    existing.filter(
      (m): m is Meeting & { calendarEventId: string } => typeof m.calendarEventId === "string",
    ),
    { truncated, nowMs, deleted },
  );

  // Batch-hydrate `users` for every attendee across the WHOLE plan (creates +
  // updates) in one query — avoids an N+1 per event.
  const planEvents = [...plan.creates, ...plan.updates.map((u) => u.ev)];
  const allEmails = Array.from(
    new Set(
      planEvents.flatMap((ev) => [
        ...(ev.attendees ?? []).map((a) => a.email.toLowerCase()),
        ...(ev.organizer?.email ? [ev.organizer.email.toLowerCase()] : []),
      ]),
    ),
  );
  const userRows = await getUsersByEmails(allEmails, conn.orgId);
  const userByEmail = new Map(
    userRows.map((u) => [u.email.toLowerCase(), { id: u.id, name: u.name, image: u.image }]),
  );

  // This owner's `upcoming` rows as they stand AFTER the plan is applied —
  // input to the dispatch pass below.
  const applied: Meeting[] = [];

  // The level auto-shared meetings land at, read once for the whole tick.
  // Every imported meeting the matrix decides to share lands here — see
  // `autoShareLevel` for why this is not the org's default sharing.
  const sharedLevel = await autoShareLevel(conn.orgId);
  const orgDefault = await chosenSharing(conn.orgId);

  for (const ev of plan.creates) {
    // The organizer owns the call. When a teammate's sync imported it first,
    // the row went to them, and on an internal call nobody could then record
    // it: the owner is not the organizer (`organizerMustAgree`) and the
    // organizer is not the owner ("HOG prep"). The organizer's
    // sync takes the row over while it is still `upcoming`. Only an internal
    // call: on a call with outside guests the teammate who imported it may
    // record it on their own rule, and handing it to an organizer whose rule
    // is "none" would leave it unrecorded.
    if (ev.organizer?.self === true) {
      const theirs = await upcomingOrgCalendarMeeting(conn.orgId, ev.meetingUrl, ev.start);
      if (
        theirs &&
        theirs.createdBy !== conn.userId &&
        theirs.organizerSelf !== true &&
        isInternalCall(theirs)
      ) {
        const next = handOverToOrganizer(theirs, ev, conn, userByEmail, sharedLevel, orgDefault);
        try {
          await upsertMeeting(next);
        } catch (err) {
          if (isUniqueViolation(err)) continue;
          throw err;
        }
        updated++;
        applied.push(next);
        continue;
      }
    }
    // Org-wide dedupe: a teammate's sync may already own this call instance
    // (one bot per call, org-wide). The planner can't see other users' rows,
    // so this guard stays here; the join_slot unique index is the backstop
    // when two syncs race past it.
    if (await orgCalendarMeetingExists(conn.orgId, ev.meetingUrl, ev.start)) continue;
    // The same rule for a delete: once the row's owner deleted the call, a
    // teammate's sync must not import it again under their own name.
    if (deletedInOrg(ev, conn.orgId, tombs)) continue;
    const meeting = materializeMeeting(ev, conn, userByEmail, nowMs, sharedLevel, orgDefault);
    try {
      await upsertMeeting(meeting);
    } catch (err) {
      if (isUniqueViolation(err)) continue; // raced another writer — theirs stands
      throw err;
    }
    created++;
    applied.push(meeting);
  }

  for (const { row, ev } of plan.updates) {
    const full = fullById.get(row.id);
    if (!full) continue; // planner rows come from `existing`; defensive only
    // No retro-promotion: `refreshMeeting` spreads the stored row first, so an
    // already-imported private meeting stays private even after the owner
    // answers the share rule or an org colleague is added to the invite. The
    // matrix is an import-time decision; this path deliberately never re-runs it.
    // A move onto a slot another row already holds (a teammate's row for the
    // same call, or a later instance of the series that was recorded) is left
    // undone: their row covers the call. Checked before the write, because the
    // unique index would refuse it on every tick, forever, and Postgres logs
    // each refusal as an ERROR (one a minute for a month).
    if (
      row.startedAt !== ev.start &&
      (await orgCalendarMeetingExists(conn.orgId, ev.meetingUrl, ev.start, row.id))
    ) {
      continue;
    }
    const next = refreshMeeting(full, ev, userByEmail);
    try {
      await upsertMeeting(next);
    } catch (err) {
      // A reschedule can land on a join_slot another row already holds (e.g. a
      // teammate's row for the same call at the new time). Leave ours as-is —
      // their bot covers the call.
      if (isUniqueViolation(err)) continue;
      throw err;
    }
    updated++;
    applied.push(next);
  }

  for (const row of plan.cancels) {
    const full = fullById.get(row.id);
    if (!full) continue;
    await upsertMeeting({ ...full, status: "cancelled" });
    cancelled++;
  }

  // What this tick created or moved — the only rows that may go late
  // (`joinableLate`): Google only just told us about them. Never on a first
  // sync (see materializeMeeting).
  const justChanged = new Set(conn.lastSyncedAt ? applied.map((m) => m.id) : []);

  // Untouched `upcoming` rows join the dispatch pass too: a sync-now click
  // minutes before an already-imported meeting must dispatch it even when the
  // diff had nothing to change.
  const touched = new Set<string>([
    ...plan.updates.map((u) => u.row.id),
    ...plan.cancels.map((r) => r.id),
  ]);
  for (const m of existing) {
    if (m.status === "upcoming" && !touched.has(m.id)) applied.push(m);
  }

  await setCalendarLastSyncedAt(conn.userId, new Date().toISOString());

  // Dispatch pass, gated per-row by the shared predicate. `shouldDispatch`
  // rejects everything not `upcoming`+botless+due, and applies the owner's
  // rule / override / declined-RSVP logic — nothing here second-guesses it.
  const rule = conn.autoJoinRule ?? "none";
  for (const m of applied) {
    if (!shouldDispatch(m, rule, Date.now(), { calendarJustChanged: justChanged.has(m.id) })) continue;
    if (await tryDispatch(m, errors)) {
      dispatched++;
      dispatchedIds.push(m.id);
    }
  }

  // Push so open clients reflect the sync without waiting on the poll. Always
  // `calendar` (last-synced moved, and the sync-now UI's "Synced …" indicator
  // reads it); `meetings` only when rows actually changed. Payload-free — the
  // client refetches its own authz'd list, so a teammate never sees this
  // owner's private imports.
  publish(conn.orgId, { topic: "calendar" });
  if (created || updated || cancelled || dispatched) {
    publish(conn.orgId, { topic: "meetings" });
  }

  return { created, updated, cancelled, dispatched, dispatchedIds, errors };
}

export async function runCalendarSync(): Promise<SyncResult> {
  if (running) {
    return {
      connections: 0,
      created: 0,
      updated: 0,
      cancelled: 0,
      dispatched: 0,
      reconciled: 0,
      photosRefreshed: 0,
      errors: [],
      skipped: true,
    };
  }
  running = true;
  const errors: string[] = [];
  let created = 0;
  let updated = 0;
  let cancelled = 0;
  let dispatched = 0;
  let reconciled = 0;
  let photosRefreshed = 0;
  // Orgs already refreshed this tick — a connection sweep visits users, but
  // photos are org-scoped, so we only need to touch each org once even when
  // several teammates in the same org have directory scope.
  const photosRefreshedOrgs = new Set<string>();

  try {
    // Reconciliation sweep piggybacks on this per-minute tick (no new endpoint or
    // datastore): flip meetings orphaned by a bot-service restart to `failed`.
    try {
      reconciled = await markStuckMeetingsFailed();
    } catch (err) {
      errors.push(`reconcile: ${err instanceof Error ? err.message : String(err)}`);
    }
    // Hours before that sweep would, settle a meeting whose bot its own
    // instance says is gone (lib/bot-reaper.ts).
    try {
      reconciled += await reconcileLostBots();
    } catch (err) {
      errors.push(`reaper: ${err instanceof Error ? err.message : String(err)}`);
    }

    // The org calendar gives anyone who signed in since the last tick their
    // row before the read below, so their meetings land on this same tick.
    try {
      await ensureOrgCalendarConnections();
    } catch (err) {
      errors.push(`org calendar: ${err instanceof Error ? err.message : String(err)}`);
    }

    // ALL connections, rule-"none" ones ordered last so an opt-in teammate wins
    // the org-wide claim on a shared meeting (see listSyncConnections).
    const connections = await listSyncConnections();
    const connByUserId = new Map(connections.map((c) => [c.userId, c]));
    // Rows dispatched by a connection's own pass this tick — the global sweep
    // below reads its due-list from the DB afterwards (so flipped rows are
    // already excluded), but this set makes the no-double-dispatch guarantee
    // explicit rather than an ordering accident.
    const dispatchedThisTick = new Set<string>();

    for (const conn of connections) {
      // The provider refused this token for good; only the user can fix it, and
      // the app is already asking them to. Asking the provider again every tick
      // would only add a failed refresh and an error line each time. Meetings
      // it already imported still dispatch through the global due-sweep below.
      if (conn.needsReconnectAt) continue;
      try {
        // Weekly people-image refresh piggybacks on this tick when the caller's
        // connection has the directory scope. Guarded by (a) the directory
        // granted (Google's `directory.readonly` or Microsoft's
        // `User.ReadBasic.All`, each in its own vocabulary: `hasPhotoScope`),
        // (b) org not already refreshed this tick, (c) the org's last refresh
        // older than PHOTO_STALE_MS (or never refreshed). A refresh failure is
        // logged but must not abort the calendar sweep.
        const photoProvider = conn.provider === "microsoft" ? "microsoft" : "google";
        if (
          hasPhotoScope(conn) &&
          !photosRefreshedOrgs.has(conn.orgId)
        ) {
          try {
            const last = await getPeopleImagesRefreshedAt(conn.orgId);
            const isStale = !last || Date.now() - last.getTime() > PHOTO_STALE_MS;
            if (isStale) {
              const accessToken = await getValidAccessToken(conn);
              await refreshPeopleImagesForOrg(
                conn.orgId,
                accessToken,
                domainOf(conn.googleEmail),
                photoProvider,
              );
              photosRefreshedOrgs.add(conn.orgId);
              photosRefreshed++;
              publish(conn.orgId, { topic: "people" });
            }
          } catch (err) {
            errors.push(
              `photos ${conn.orgId}: ${err instanceof Error ? err.message : String(err)}`,
            );
          }
        }

        const one = await syncOneConnection(conn);
        created += one.created;
        updated += one.updated;
        cancelled += one.cancelled;
        dispatched += one.dispatched;
        for (const id of one.dispatchedIds) dispatchedThisTick.add(id);
        for (const e of one.errors) errors.push(e);
      } catch (err) {
        errors.push(`conn ${conn.userId}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }

    // Global due-sweep — the ONLY path that promotes `upcoming` rows outside a
    // connection's own sync pass. `listDueUpcomingMeetings` returns exclusively
    // `upcoming` + botless rows with start ≤ now+lead, so nothing here can
    // touch a dispatched/live/done meeting. A row whose owner's connection was
    // deleted resolves to rule "none" and never dispatches (it ages out via
    // the missed→failed flip below).
    // Reap dispatch claims orphaned by a crash mid-createBot: `pending:` bot_id
    // + still `upcoming`, past the grace window → failed "missed join window".
    // Without this a crashed claim wedges its row forever (invisible to both
    // listDueUpcomingMeetings and markStuckMeetingsFailed) — see the helper's
    // doc comment for the YAGNI ceiling.
    try {
      reconciled += await reapStaleDispatchClaims(
        new Date(Date.now() - DISPATCH_GRACE_MS).toISOString(),
      );
    } catch (err) {
      errors.push(`reap-claims: ${err instanceof Error ? err.message : String(err)}`);
    }

    // Orgs whose rows the global sweep changed (missed→failed or dispatched) —
    // published once at the end so open clients reflect it within a poll's
    // wait instead of after one.
    const sweepChangedOrgs = new Set<string>();

    const dueBefore = new Date(Date.now() + DISPATCH_LEAD_MS).toISOString();
    for (const m of await listDueUpcomingMeetings(dueBefore)) {
      if (dispatchedThisTick.has(m.id)) continue;
      const rule = connByUserId.get(m.createdBy ?? "")?.autoJoinRule ?? "none";
      const nowMs = Date.now();
      if (dispatchTiming(m.startedAt, nowMs) === "missed") {
        // Grace window closed before a bot ever went — record the miss
        // explicitly instead of leaving the row to churn every tick or be
        // mislabeled by the stuck-sweep hours later. WHICH miss it was comes
        // from the same brain dispatch uses: only a meeting we meant to record
        // can fail to be recorded. When the rule/override/RSVP said don't join,
        // the bot's absence is the intended outcome, and calling that "failed"
        // turned every past meeting of a rule-"none" user into a red error in
        // their history.
        const wanted = decideAutoJoin({
          rule,
          override: m.autoJoinOverride,
          internal: isInternalCall(m),
          organizerSelf: m.organizerSelf,
          selfResponseStatus: m.selfResponseStatus,
        }).join;
        try {
          const settled: Meeting =
            wanted
              ? {
                  ...m,
                  status: "failed",
                  failureReason:
                    m.dispatchError === "capacity"
                      ? "missed join window: every notetaker was busy in another meeting"
                      : m.dispatchError === "playground_limit"
                        ? "missed join window: your playground notetaker was already in another meeting"
                        : "missed join window",
                  failureCode: "missed_join_window" as const,
                }
              : { ...m, status: "not_recorded" };
          await upsertMeeting(settled);
          // A meeting the notetaker meant to join and missed is the owner's news (lib/notifications.ts).
          await notifyBotStatus(m, settled);
          if (m.orgId) sweepChangedOrgs.add(m.orgId);
        } catch (err) {
          errors.push(`missed ${m.id}: ${err instanceof Error ? err.message : String(err)}`);
        }
        continue;
      }
      if (shouldDispatch(m, rule, nowMs) && (await tryDispatch(m, errors))) {
        dispatched++;
        if (m.orgId) sweepChangedOrgs.add(m.orgId);
      }
      // Not due yet, rule says skip, or owner declined: leave it `upcoming` —
      // the rule/override may still change before start.
    }
    for (const orgId of sweepChangedOrgs) publish(orgId, { topic: "meetings" });

    return {
      connections: connections.length,
      created,
      updated,
      cancelled,
      dispatched,
      reconciled,
      photosRefreshed,
      errors,
    };
  } finally {
    running = false;
  }
}
